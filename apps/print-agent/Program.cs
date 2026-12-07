using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using StagePrintAgent;

if (!OperatingSystem.IsWindows()) return 2;
var directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StageInventory", "PrintAgent");
var vault = new WindowsVault(directory);
using var mutex = new Mutex(initiallyOwned: true, "Local\\StageInventory.PrintAgent", out var ownsMutex);
if (!ownsMutex)
{
    Console.Error.WriteLine("STAGE Print Agent läuft bereits in dieser Windows-Sitzung.");
    return 2;
}
using var shutdown = new CancellationTokenSource();
Console.CancelKeyPress += (_, args) => { args.Cancel = true; shutdown.Cancel(); };

try
{
    if (args is ["printers"])
    {
        foreach (var queue in Spooler.BrotherQueues()) Console.WriteLine(queue);
        return 0;
    }
    if (args is ["pair", var address])
    {
        var server = ServerUri(address);
        Console.Write("Einmalcode eingeben: ");
        string pairing = ReadPairingCode();
        using var client = Client(server, "StagePair", pairing);
        using var response = await Post(client, "agents/register", new { pairing }, shutdown.Token);
        var paired = await response.Content.ReadFromJsonAsync<PairingResult>(shutdown.Token)
            ?? throw new InvalidDataException("Der Server hat keine Kopplung bestätigt.");
        vault.Save("agent.dat", new AgentSettings(server.ToString(), paired.Id, paired.Token));
        Console.WriteLine("Der Agent ist gekoppelt. Starte ihn mit dem Befehl run.");
        return 0;
    }
    if (args is ["run"])
    {
        var settings = vault.Read<AgentSettings>("agent.dat")
            ?? throw new InvalidOperationException("Kopple den Agent zuerst mit pair <HTTPS-Adresse>.");
        using var client = Client(ServerUri(settings.Address), "StageAgent", settings.Token);
        await Run(client, vault, settings.Id, shutdown.Token);
        return 0;
    }
    Console.WriteLine("STAGE Print Agent · pair <HTTPS-Adresse> | printers | run");
    return args.Length == 0 ? 0 : 2;
}
catch (OperationCanceledException) when (shutdown.IsCancellationRequested)
{
    return 0;
}
catch (Exception error) when (error is HttpRequestException or InvalidOperationException or InvalidDataException or IOException or System.ComponentModel.Win32Exception)
{
    Console.Error.WriteLine(error.Message);
    return 1;
}

static Uri ServerUri(string value)
{
    if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps
        || uri.UserInfo.Length != 0 || uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0)
        throw new InvalidOperationException("Gib die HTTPS-Adresse des Servers ohne Pfad oder Anmeldedaten ein.");
    return uri;
}

static HttpClient Client(Uri server, string scheme, string token)
{
    var handler = new HttpClientHandler { AllowAutoRedirect = false };
    var client = new HttpClient(handler) { BaseAddress = new Uri(server, "api/v1/"), Timeout = TimeSpan.FromSeconds(35) };
    client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(scheme, token);
    return client;
}

static string ReadPairingCode()
{
    if (Console.IsInputRedirected)
      return Console.ReadLine()?.Trim() ?? throw new InvalidOperationException("Einmalcode fehlt.");
    var code = new System.Text.StringBuilder();
    while (true)
    {
        var key = Console.ReadKey(intercept: true);
        if (key.Key == ConsoleKey.Enter) break;
        if (key.Key == ConsoleKey.Backspace && code.Length > 0) code.Length--;
        else if (!char.IsControl(key.KeyChar) && code.Length < 100) code.Append(key.KeyChar);
    }
    Console.WriteLine();
    return code.ToString().Trim();
}

static async Task<HttpResponseMessage> Post(HttpClient client, string path, object body, CancellationToken cancellation)
{
    var response = await client.PostAsJsonAsync(path, body, cancellation);
    if (response.IsSuccessStatusCode) return response;
    var code = response.StatusCode;
    response.Dispose();
    throw new HttpRequestException($"Serverantwort HTTP {(int)code}.", null, code);
}

static async Task Run(HttpClient client, WindowsVault vault, Guid agentId, CancellationToken cancellation)
{
    var lastHeartbeat = DateTimeOffset.MinValue;
    var delay = 2;
    var prefix = $"job-{agentId:N}-";
    Console.WriteLine("STAGE Print Agent wartet auf Druckaufträge.");
    while (!cancellation.IsCancellationRequested)
    {
        try
        {
            if (DateTimeOffset.UtcNow - lastHeartbeat > TimeSpan.FromSeconds(30))
            {
                using var heartbeat = await Post(client, "agents/heartbeat", new { printers = Spooler.BrotherQueues() }, cancellation);
                lastHeartbeat = DateTimeOffset.UtcNow;
            }

            foreach (var file in Directory.EnumerateFiles(vault.DirectoryPath, prefix + "*.dat"))
            {
                var name = Path.GetFileName(file);
                var pending = vault.Read<JobState>(name);
                if (pending is null || pending.Delivered) continue;
                await Deliver(client, vault, name, pending, cancellation);
            }

            using var next = await Post(client, "agents/claim", new { }, cancellation);
            if (next.StatusCode != HttpStatusCode.NoContent)
            {
                if (next.Content.Headers.ContentLength > 28_000_000) throw new InvalidDataException("Der Druckauftrag ist zu groß.");
                var job = await next.Content.ReadFromJsonAsync<ClaimedJob>(cancellation)
                    ?? throw new InvalidDataException("Der Druckauftrag enthält keine Daten.");
                var name = prefix + job.Id.ToString("N") + ".dat";
                var state = vault.Read<JobState>(name);
                if (state is null)
                {
                    state = new JobState(job.Id, job.Claim, "UNKNOWN", "Die physische Ausgabe konnte nach einer Unterbrechung nicht verifiziert werden.", false);
                    vault.Save(name, state);
                    var result = ValidateAndPrint(job);
                    state = state with { Status = result.Status, Message = result.Message };
                    vault.Save(name, state);
                }
                await Deliver(client, vault, name, state, cancellation);
            }
            delay = 2;
        }
        catch (HttpRequestException error) when (!cancellation.IsCancellationRequested
            && error.StatusCode is not HttpStatusCode.Unauthorized and not HttpStatusCode.Forbidden)
        {
            Console.Error.WriteLine($"Verbindung erneut versuchen: {error.Message}");
            delay = Math.Min(60, delay * 2);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            Console.Error.WriteLine("Zeitüberschreitung der Serververbindung.");
            delay = Math.Min(60, delay * 2);
        }
        await Task.Delay(TimeSpan.FromSeconds(delay), cancellation);
    }
}

static async Task Deliver(HttpClient client, WindowsVault vault, string file, JobState state, CancellationToken cancellation)
{
    try
    {
        using var response = await Post(client, $"agents/jobs/{state.JobId:D}/result",
            new { state.Claim, state.Status, state.Message }, cancellation);
    }
    catch (HttpRequestException error) when (error.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.NotFound)
    {
        Console.Error.WriteLine($"Server hat den Druckauftrag {state.JobId:D} bereits geschlossen.");
    }
    vault.Save(file, state with { Delivered = true, Claim = "" });
}

static Outcome ValidateAndPrint(ClaimedJob job)
{
    if (job.Payload.Length > 26_700_000 || job.Sha256.Length != 64 || job.Claim.Length != 43 || job.QueueName.Length > 200)
        return new("FAILED", "Der Server lieferte einen ungültigen Druckauftrag.");
    byte[] bytes;
    try
    {
        bytes = Convert.FromBase64String(job.Payload);
        var hash = Convert.FromHexString(job.Sha256);
        if (bytes.Length < 420 || bytes.Length > 20_100_000 || bytes.AsSpan(0, 400).ContainsAnyExcept((byte)0)
            || bytes[400] != 0x1b || bytes[401] != 0x40 || bytes[^1] != 0x1a
            || !CryptographicOperations.FixedTimeEquals(SHA256.HashData(bytes), hash))
            return new("FAILED", "Prüfsumme oder Brother-Rasterformat ist ungültig.");
    }
    catch (FormatException)
    {
        return new("FAILED", "Druckdaten sind beschädigt.");
    }
    try
    {
        return Spooler.Submit(job.QueueName, job.Id, bytes);
    }
    catch (System.ComponentModel.Win32Exception)
    {
        return new("UNKNOWN", "Windows meldet einen Spooler-Fehler. Prüfe die Ausgabe vor einem Nachdruck.");
    }
}

internal sealed record PairingResult(Guid Id, string Token);
internal sealed record AgentSettings(string Address, Guid Id, string Token);
internal sealed record ClaimedJob(Guid Id, string QueueName, string Claim, string Payload, string Sha256);
internal sealed record JobState(Guid JobId, string Claim, string Status, string Message, bool Delivered);
