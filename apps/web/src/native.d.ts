interface Window {
  Capacitor?: {
    getPlatform(): string;
    Plugins: {
      StageDevice?: {
        scan(options: { continuous: boolean; sound: boolean; vibration: boolean }): Promise<void>;
        addListener(event: 'barcode', callback: (result: { value: string }) => void): Promise<{ remove(): Promise<void> }>;
        settings(): Promise<void>;
        capabilities(): Promise<{ push: boolean; versionCode: number }>;
        installUpdate(options: { sha256: string; size: number; versionCode: number }): Promise<void>;
      };
      StageStore?: {
        get(options: { key: string }): Promise<{ value: string | null }>;
        list(options: { prefix: string }): Promise<{ values: string[] }>;
        update(options: { sets: [string, string][]; deletions: string[]; prefixes: string[] }): Promise<void>;
      };
      StageSession?: {
        request(options: { path: string; body: string }): Promise<{ status: number; body: string }>;
      };
      PushNotifications?: {
        requestPermissions(): Promise<{ receive: string }>;
        register(): Promise<void>;
        unregister(): Promise<void>;
        addListener(event: string, callback: (event: { value?: string }) => void): Promise<{ remove(): Promise<void> }>;
      };
    };
  };
  stageDesktop?: {
    version(): Promise<string | null>;
    notify(id: string): void;
    onNotificationClick(callback: () => void): () => void;
  };
}
