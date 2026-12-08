import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { findFFmpeg } from "../browser/ffmpeg.js";

export interface SequenceFiles {
  files: string[];
  /** How many of the frames (one file each, in play order) were filled from a neighbour. */
  missing: number;
}

/** Finds each image on disk, filling a missing one from its neighbour; `null` when none exist. */
export function resolveSequenceFiles(
  images: readonly string[],
  locate: (image: string) => string | undefined,
): SequenceFiles | null {
  const found = images.map((image) => locate(image));
  const first = found.find((file) => file !== undefined);
  if (first === undefined) return null;
  let held = first;
  const files = found.map((file) => {
    held = file ?? held;
    return held;
  });
  return { files, missing: found.filter((file) => file === undefined).length };
}

const quote = (file: string) => `'${file.replace(/'/g, `'\\''`)}'`;

/**
 * An ffconcat list showing each file for one frame. `option framerate` stops FFmpeg rounding each
 * `duration` to a 25 fps grid (at 60 fps that lost or repeated two frames in three). The last file
 * is listed again, as the concat demuxer otherwise drops its time.
 */
export function concatList(files: string[], rate: number): string {
  const frame = (file: string) => [`file ${quote(file)}`, `option framerate ${rate}`];
  const lines = files.flatMap((file) => [...frame(file), `duration ${1 / rate}`]);
  return ["ffconcat version 1.0", ...lines, ...frame(files[files.length - 1] ?? ""), ""].join("\n");
}

export function ffmpegSequenceArgs(
  listFile: string,
  firstImage: string,
  rate: number,
  frameCount: number,
  out: string,
): string[] {
  // EXR holds linear light; without this it encodes dark.
  const linear = extname(firstImage).toLowerCase() === ".exr" ? ["-apply_trc", "iec61966_2_1"] : [];
  return [
    "-v",
    "error",
    "-y",
    ...linear,
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-vf",
    "pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p",
    // One output frame per listed image, at the rate: the count is bounded, not left to timestamps.
    "-frames:v",
    String(frameCount),
    "-r",
    String(rate),
    "-c:v",
    "libx264",
    "-crf",
    "16",
    "-preset",
    "fast",
    "-movflags",
    "+faststart",
    out,
  ];
}

/** Encodes the files into one H.264 video at `rate`. Returns false when it cannot. */
export function encodeSequence(files: string[], rate: number, out: string): boolean {
  const ffmpeg = findFFmpeg();
  const first = files[0];
  if (!ffmpeg || first === undefined) return false;
  const folder = mkdtempSync(join(tmpdir(), "hf-seq-"));
  try {
    const list = join(folder, "images.ffconcat");
    writeFileSync(list, concatList(files, rate), "utf-8");
    execFileSync(ffmpeg, ffmpegSequenceArgs(list, first, rate, files.length, out), {
      timeout: 600_000,
    });
    return existsSync(out);
  } catch {
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
