export type ImaItem = { id: string; title: string; type: number };
export type ImaPage = { items: ImaItem[]; cursor: string };
export type ImaFile = { name: string; bytes: Uint8Array<ArrayBuffer> };
export type ImaRequest = { clientId: string; apiKey: string } & (
  | { action: "libraries"; query: string; cursor?: string }
  | { action: "entries"; libraryId: string; folderId?: string; cursor?: string }
  | { action: "read"; mediaId: string; title: string; mediaType: number }
);


declare global {
  interface PlanPilotDesktopModel {
    id: string;
    name: string;
    path: string;
    sizeBytes: number;
    kind: "embedding" | "generation";
  }

  interface Window {
    planpilotDesktop?: {
      workspaceBackup?: (action: "list" | "export" | "restore", name?: string) => Promise<null | {
        rows?: { name: string; size: number; created: number }[];
        failed?: boolean;
      }>;
      workTranscriptionStatus?(): Promise<boolean>;
      requestWorkMicrophone?(): Promise<boolean>;
      transcribeWorkAudio?(bytes?: Uint8Array): Promise<{ text: string } | { error: string } | null>;
      organizeWorkTranscript?(text: string): Promise<{ text: string } | { error: string }>;
      cancelWorkTranscription?(): Promise<void>;
      readIma?(request: ImaRequest): Promise<{ data: ImaPage | ImaFile } | { error: string }>;
      completeQuickCapture?(saved: boolean): Promise<void>;
      openQuickWorkbench?(): Promise<void>;
      controlQuickWorkbench?(action: "pin" | "collapse" | "expand" | "close" | "today" | "notes" | "coach"): Promise<boolean>;
      getEnvironment(): Promise<{ isDesktop: true; appVersion: string; installationId: string; deviceName: string; platform: string }>;
      getModelPreferences(): Promise<{ modelDirectory: string; selectedModel: string; models: PlanPilotDesktopModel[] }>;
      chooseModelDirectory(): Promise<{ modelDirectory: string; selectedModel: string; models: PlanPilotDesktopModel[] } | null>;
      selectModel(modelPath: string): Promise<{ modelDirectory: string; selectedModel: string; models: PlanPilotDesktopModel[] }>;
      downloadModel(sourceUrl: string): Promise<{ modelDirectory: string; selectedModel: string; models: PlanPilotDesktopModel[] }>;
      onModelDownloadProgress(callback: (value: { filename: string; receivedBytes: number; totalBytes: number }) => void): () => void;
      getPrivateSpacePreferences(): Promise<{ privateSpaceDirectory: string; privateSpaceId: string }>;
      preparePrivateSpace(name: string): Promise<{ manifest: { id: string; name: string; storageRoot: string; status: "prepared" } } | null>;
    };
  }
}
