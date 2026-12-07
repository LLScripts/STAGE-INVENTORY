using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace StagePrintAgent;

internal sealed class WindowsVault(string directory)
{
    internal string DirectoryPath => directory;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal T? Read<T>(string name) where T : class
    {
        var path = Path.Combine(directory, name);
        if (!File.Exists(path)) return null;
        var clear = Transform(File.ReadAllBytes(path), decrypt: true);
        try
        {
            return JsonSerializer.Deserialize<T>(clear, JsonOptions);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(clear);
        }
    }

    internal void Save<T>(string name, T value)
    {
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, name);
        var temp = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
        var clear = JsonSerializer.SerializeToUtf8Bytes(value, JsonOptions);
        try
        {
            var bytes = Transform(clear, decrypt: false);
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
            CryptographicOperations.ZeroMemory(clear);
        }
    }

    private static byte[] Transform(byte[] input, bool decrypt)
    {
        var value = new Blob { Size = input.Length, Data = Marshal.AllocHGlobal(input.Length) };
        try
        {
            Marshal.Copy(input, 0, value.Data, input.Length);
            var success = decrypt
                ? CryptUnprotectData(ref value, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, out var output)
                : CryptProtectData(ref value, null, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 1, out output);
            if (!success) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                var result = new byte[output.Size];
                Marshal.Copy(output.Data, result, 0, result.Length);
                return result;
            }
            finally
            {
                var zeros = new byte[output.Size];
                Marshal.Copy(zeros, 0, output.Data, zeros.Length);
                LocalFree(output.Data);
            }
        }
        finally
        {
            var zeros = new byte[input.Length];
            Marshal.Copy(zeros, 0, value.Data, zeros.Length);
            Marshal.FreeHGlobal(value.Data);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Blob
    {
        internal int Size;
        internal IntPtr Data;
    }

    [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CryptProtectData(ref Blob input, string? description, IntPtr entropy, IntPtr reserved, IntPtr prompt, uint flags, out Blob output);

    [DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CryptUnprotectData(ref Blob input, IntPtr description, IntPtr entropy, IntPtr reserved, IntPtr prompt, uint flags, out Blob output);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr pointer);
}
