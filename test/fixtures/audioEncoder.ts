/** Each encode has its own listeners and writes the requested number of bytes. */
export function successfulAudioEncoder(outputBytes: number) {
  const fs = jest.requireActual<typeof import("node:fs")>("node:fs");
  const handlers = new Map<string, () => void>();
  const command = {
    audioCodec: jest.fn(() => command),
    outputOptions: jest.fn(() => command),
    toFormat: jest.fn(() => command),
    on: jest.fn((event: string, callback: () => void) => {
      handlers.set(event, callback);
      return command;
    }),
    save: jest.fn((outputPath: string) => {
      fs.writeFileSync(outputPath, Buffer.alloc(outputBytes));
      handlers.get("end")?.();
      return command;
    }),
  };
  return command;
}
