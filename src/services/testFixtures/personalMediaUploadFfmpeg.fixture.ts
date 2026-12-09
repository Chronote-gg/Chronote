import { jest } from "@jest/globals";
import * as fs from "node:fs";
import * as path from "node:path";

export type FfmpegFakeRun = {
  outputPath: string;
  outputOptions: string[];
  concatList?: string;
};

export function createPersonalUploadFfmpegFake(state: {
  getConcatLists: () => string[];
  isHeld: () => boolean;
  captureEnd: (handler: (() => void) | undefined) => void;
  getKill: () => ReturnType<typeof jest.fn>;
  getRuns?: () => FfmpegFakeRun[];
  failureFor?: (outputPath: string) => Error | undefined;
}) {
  const ffmpeg = jest.fn(() => {
    const handlers: {
      endHandler: (() => void) | undefined;
      errorHandler: ((error?: Error) => void) | undefined;
    } = { endHandler: undefined, errorHandler: undefined };
    const command = {
      ...handlers,
      inputPath: "",
      outputPath: "",
      outputOptionList: [] as string[],
      noVideo() {
        return this;
      },
      audioCodec() {
        return this;
      },
      audioBitrate() {
        return this;
      },
      audioChannels() {
        return this;
      },
      audioFrequency() {
        return this;
      },
      input(inputPath: string) {
        this.inputPath = inputPath;
        return this;
      },
      inputOptions() {
        return this;
      },
      outputOptions(options: string[]) {
        this.outputOptionList.push(...options);
        return this;
      },
      complexFilter() {
        return this;
      },
      output(outputPath: string) {
        this.outputPath = outputPath;
        return this;
      },
      on(event: string, handler: (error?: Error) => void) {
        if (event === "end") this.endHandler = handler;
        if (event === "error") this.errorHandler = handler;
        return this;
      },
      kill: state.getKill(),
      run() {
        const concatList = this.inputPath.endsWith(".txt")
          ? fs.readFileSync(this.inputPath, "utf8")
          : undefined;
        if (concatList !== undefined) state.getConcatLists().push(concatList);
        state.getRuns?.().push({
          outputPath: this.outputPath,
          outputOptions: [...this.outputOptionList],
          concatList,
        });
        const failure = state.failureFor?.(this.outputPath);
        if (failure) {
          this.errorHandler?.(failure);
          return this;
        }
        if (this.outputPath) {
          fs.mkdirSync(path.dirname(this.outputPath), { recursive: true });
          // The segment muxer expands the %03d pattern into numbered chunks.
          const writtenPath = this.outputPath.replace("%03d", "000");
          fs.writeFileSync(writtenPath, Buffer.from("audio"));
        }
        if (state.isHeld()) state.captureEnd(this.endHandler);
        else this.endHandler?.();
        return this;
      },
    };
    return command;
  });
  Object.assign(ffmpeg, {
    ffprobe: jest.fn(
      (
        _filePath: string,
        callback: (
          error: null,
          metadata: { format: { duration: number } },
        ) => void,
      ) => callback(null, { format: { duration: 1 } }),
    ),
  });
  return ffmpeg;
}
