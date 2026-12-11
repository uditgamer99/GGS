import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { evidence } from "../core/types.ts";
import { toPosixRelative } from "../core/glob.ts";
import { ValidationError } from "../core/errors.ts";
import { asRecord, requiredString } from "./validation.ts";
import type { ToolDefinition, ToolInput } from "./types.ts";

const FORMATS = new Set([
  ".glb",
  ".gltf",
  ".fbx",
  ".obj",
  ".blend",
  ".vrm",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".wav",
  ".ogg",
  ".mp3",
  ".flac",
  ".anim",
]);

type SignatureCheck = { ok: boolean; note: string };

function signature(extension: string, head: Buffer, text: string): SignatureCheck | undefined {
  switch (extension) {
    case ".glb":
      return { ok: head.subarray(0, 4).toString() === "glTF", note: "GLB magic 'glTF'" };
    case ".gltf":
      return { ok: text.trimStart().startsWith("{") && text.includes('"asset"'), note: "glTF JSON object" };
    case ".png":
      return { ok: head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), note: "PNG magic" };
    case ".jpg":
    case ".jpeg":
      return { ok: head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff, note: "JPEG SOI marker" };
    case ".webp":
      return {
        ok: head.subarray(0, 4).toString() === "RIFF" && head.subarray(8, 12).toString() === "WEBP",
        note: "RIFF/WEBP",
      };
    case ".wav":
      return {
        ok: head.subarray(0, 4).toString() === "RIFF" && head.subarray(8, 12).toString() === "WAVE",
        note: "RIFF/WAVE",
      };
    case ".ogg":
      return { ok: head.subarray(0, 4).toString() === "OggS", note: "OggS" };
    case ".flac":
      return { ok: head.subarray(0, 4).toString() === "fLaC", note: "FLAC" };
    case ".mp3":
      return { ok: head.subarray(0, 3).toString() === "ID3" || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0), note: "MP3 frame/ID3" };
    case ".fbx":
      return {
        ok: head.toString("utf8").includes("Kaydara FBX") || text.includes("FBXHeaderExtension"),
        note: "FBX header",
      };
    case ".blend":
      return { ok: head.toString("utf8").startsWith("BLENDER"), note: "Blender header" };
    case ".obj":
    case ".anim":
      return undefined;
    case ".vrm":
      return { ok: head.subarray(0, 4).toString() === "glTF", note: "VRM (GLB container)" };
    default:
      return undefined;
  }
}

export const inspectAssetTool: ToolDefinition = {
  name: "inspect_asset",
  description:
    "Inspect a 3D/audio/texture asset: size, SHA-256, format support and signature validity. Read-only.",
  permission: "asset.inspect",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return { path: requiredString(input, "path", 1024) };
  },
  summarize(input) {
    return `inspect_asset ${String(input.path)}`;
  },
  async execute(ctx, input) {
    const absolute = ctx.access.path(ctx.agent.id, "asset.inspect", String(input.path), "read");
    const info = await stat(absolute);
    if (!info.isFile()) throw new ValidationError("Asset path must be a file");
    const relative = toPosixRelative(ctx.root, absolute);
    const extension = extname(absolute).toLowerCase();
    const supported = FORMATS.has(extension);
    const buffer = await readFile(absolute);
    const head = buffer.subarray(0, 64);
    const text = buffer.subarray(0, 4096).toString("utf8");
    const hash = createHash("sha256").update(buffer).digest("hex");

    let check: SignatureCheck | undefined;
    if (info.size > 0 && supported) check = signature(extension, head, text);
    let status: "PASS" | "FAIL" | "NOT_TESTED";
    let note: string;
    if (info.size === 0) {
      status = "FAIL";
      note = "Empty file";
    } else if (!supported) {
      status = "NOT_TESTED";
      note = `Unsupported extension ${extension || "(none)"}`;
    } else if (!check) {
      status = "PASS";
      note = "Text/format accepted without a binary signature check";
    } else if (check.ok) {
      status = "PASS";
      note = check.note;
    } else {
      status = "FAIL";
      note = `Signature mismatch (${check.note})`;
    }

    const item = evidence("AUTO", status, `asset:${relative}`, `${note} | ${info.size} bytes | sha256 ${hash}`);
    return {
      output: [
        `Asset: ${relative}`,
        `Size: ${info.size} bytes`,
        `Format: ${extension || "unknown"} (${supported ? "supported" : "unsupported"})`,
        `SHA-256: ${hash}`,
        `Signature: ${check ? (check.ok ? "OK" : "MISMATCH") : "n/a"}`,
        `Result: ${status} - ${note}`,
      ].join("\n"),
      data: {
        evidence: [item],
        path: relative,
        size: info.size,
        sha256: hash,
        supported,
        format: extension,
        status,
      },
    };
  },
};
