export type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
} from "@spiritagent/ui/rendering/media-types";
export type SaveLocalImageAs = (filePath: string) => Promise<boolean>;
