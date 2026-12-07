using System.ComponentModel;
using System.Runtime.InteropServices;

namespace StagePrintAgent;

internal static class Spooler
{
    private const uint LocalPrinters = 2;

    internal static string[] BrotherQueues()
    {
        EnumPrinters(LocalPrinters, null, 2, IntPtr.Zero, 0, out var bytes, out _);
        if (bytes == 0) return [];
        var memory = Marshal.AllocHGlobal((int)bytes);
        try
        {
            if (!EnumPrinters(LocalPrinters, null, 2, memory, bytes, out _, out var count))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            var size = Marshal.SizeOf<PrinterInfo>();
            var queues = new List<string>();
            for (var index = 0; index < count; index++)
            {
                var printer = Marshal.PtrToStructure<PrinterInfo>(memory + index * size);
                if (printer.DriverName?.Contains("Brother QL-800", StringComparison.OrdinalIgnoreCase) == true
                    && !string.IsNullOrWhiteSpace(printer.PrinterName))
                    queues.Add(printer.PrinterName);
            }
            return queues.Distinct(StringComparer.Ordinal).ToArray();
        }
        finally
        {
            Marshal.FreeHGlobal(memory);
        }
    }

    internal static Outcome Submit(string queue, Guid jobId, byte[] payload)
    {
        if (!BrotherQueues().Contains(queue, StringComparer.Ordinal))
            return new("FAILED", "Die lokale Brother-QL-800-Warteschlange ist nicht verfügbar.");
        if (!OpenPrinter(queue, out var printer, IntPtr.Zero))
            return new("FAILED", $"Warteschlange konnte nicht geöffnet werden (Win32 {Marshal.GetLastWin32Error()}).");
        try
        {
            var document = new DocInfo { Name = $"STAGE INVENTORY {jobId:D}", DataType = "RAW" };
            var job = StartDocPrinter(printer, 1, ref document);
            if (job == 0)
                return new("FAILED", $"Spooler hat den Auftrag abgelehnt (Win32 {Marshal.GetLastWin32Error()}).");
            var wrote = WritePrinter(printer, payload, payload.Length, out var written);
            var ended = EndDocPrinter(printer);
            if (!wrote || written != payload.Length || !ended)
                return new("UNKNOWN", "Die Übergabe war unvollständig. Prüfe den Drucker vor einem Nachdruck.");
            return new("SUBMITTED", $"Windows-Spooler hat Auftrag {job} angenommen.");
        }
        finally
        {
            ClosePrinter(printer);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PrinterInfo
    {
        public string? ServerName;
        public string? PrinterName;
        public string? ShareName;
        public string? PortName;
        public string? DriverName;
        public string? Comment;
        public string? Location;
        public IntPtr DevMode;
        public string? SeparatorFile;
        public string? PrintProcessor;
        public string? DataType;
        public string? Parameters;
        public IntPtr SecurityDescriptor;
        public uint Attributes;
        public uint Priority;
        public uint DefaultPriority;
        public uint StartTime;
        public uint UntilTime;
        public uint Status;
        public uint Jobs;
        public uint AveragePpm;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo
    {
        public string Name;
        public string? OutputFile;
        public string DataType;
    }

    [DllImport("winspool.drv", EntryPoint = "EnumPrintersW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumPrinters(uint flags, string? name, uint level, IntPtr buffer, uint size, out uint needed, out uint count);

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint StartDocPrinter(IntPtr printer, uint level, ref DocInfo document);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] data, int length, out int written);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr printer);
}

internal sealed record Outcome(string Status, string Message);
