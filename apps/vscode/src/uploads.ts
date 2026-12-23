import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { UPLOAD_CHUNK_BYTES, type Request } from "@thesia/vscode-protocol";

type Upload = {
  directory: string;
  path: string;
  name: string;
  size: number;
  received: number;
  file: FileHandle;
};

export class UploadManager {
  readonly #uploads = new Map<string, Upload>();

  async start(request: Extract<Request, { kind: "uploadStart" }>, isActive: () => boolean) {
    if (
      this.#uploads.has(request.upload) ||
      !Number.isSafeInteger(request.size) ||
      request.size <= 0
    ) {
      throw new Error("Invalid audio upload.");
    }
    const directory = await mkdtemp(join(tmpdir(), "thesia-"));
    const path = join(directory, `audio${extname(basename(request.name))}`);
    try {
      const file = await open(path, "wx", 0o600);
      if (!isActive()) {
        await file.close();
        throw new Error("The upload was cancelled.");
      }
      this.#uploads.set(request.upload, {
        directory,
        path,
        name: request.name,
        file,
        size: request.size,
        received: 0,
      });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async chunk(request: Extract<Request, { kind: "uploadChunk" }>) {
    const upload = this.#uploads.get(request.upload);
    if (!upload) throw new Error("Upload cancelled.");
    try {
      if (request.base64.length > Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4)
        throw new Error("Upload chunk is too large.");
      const chunk = Buffer.from(request.base64, "base64");
      if (chunk.length > UPLOAD_CHUNK_BYTES || upload.received + chunk.length > upload.size) {
        throw new Error("Invalid upload size.");
      }
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await upload.file.write(chunk, offset, chunk.length - offset);
        if (!bytesWritten) throw new Error("The upload could not be written.");
        offset += bytesWritten;
      }
      upload.received += chunk.length;
    } catch (error) {
      await this.cancel(request.upload);
      throw error;
    }
  }

  async finish(
    key: string,
    add: (upload: Pick<Upload, "path" | "name" | "directory">) => Promise<number | undefined>,
  ) {
    const upload = this.#uploads.get(key);
    if (!upload) throw new Error("Upload cancelled.");
    this.#uploads.delete(key);
    let imported = false;
    try {
      await upload.file.close();
      if (upload.received !== upload.size) throw new Error("Upload is incomplete.");
      // Only a track with an assigned ID takes ownership of the directory.
      const trackId = await add(upload);
      imported = trackId !== undefined;
      return trackId;
    } finally {
      if (!imported) await rm(upload.directory, { recursive: true, force: true });
    }
  }

  async cancel(key: string) {
    const upload = this.#uploads.get(key);
    if (!upload) return;
    this.#uploads.delete(key);
    try {
      await upload.file.close();
    } finally {
      await rm(upload.directory, { recursive: true, force: true });
    }
  }

  async cancelAll() {
    await Promise.all([...this.#uploads.keys()].map((key) => this.cancel(key)));
  }
}
