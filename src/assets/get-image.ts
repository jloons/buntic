import { resolveConfig } from "../config.ts";
import { PhotoProcessor, type GetImageOptions, type GetImageResult } from "./photo-tag.ts";

let activeProcessor: PhotoProcessor | null = null;

export function setActivePhotoProcessor(processor: PhotoProcessor | null): void {
  activeProcessor = processor;
}

export function getActivePhotoProcessor(): PhotoProcessor | null {
  return activeProcessor;
}

/**
 * Programmatic image optimization API for `.data.ts` loaders and endpoints.
 * Uses the active Builder/DevServer pipeline so emitted assets are automatically
 * written to `dist/assets/images/` (or served in `buntic dev`).
 */
export async function getImage(options: GetImageOptions): Promise<GetImageResult> {
  if (activeProcessor) {
    return activeProcessor.getImage(options);
  }
  const config = await resolveConfig(".");
  const standalone = new PhotoProcessor(config);
  return standalone.getImage(options);
}
