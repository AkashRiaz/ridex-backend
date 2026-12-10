import { cloudinary } from "../lib/cloudinary";
import { config } from "../config";

type TUploadOptions = {
  folder?: string;
  // "private": not publicly reachable; read only through signed, expiring links
  type?: "upload" | "private";
};

export type TUploadResult = {
  secure_url: string;
  public_id: string;
  resource_type: string;
  format: string;
  bytes: number;
  width: number | null;
  height: number | null;
};

export const uploadToCloudinary = (
  file: Express.Multer.File,
  options: TUploadOptions = {},
) => {
  return new Promise<TUploadResult>((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        resource_type: "auto",
        ...(options.folder && { folder: options.folder }),
        ...(options.type && { type: options.type }),
      },

      (error, result) => {
        if (error) {
          reject(error);
          return;
        }

        if (!result) {
          reject(new Error("Cloudinary upload failed"));

          return;
        }

        resolve({
          secure_url: result.secure_url,

          public_id: result.public_id,

          resource_type: result.resource_type,

          format: result.format ?? file.originalname.split(".").pop() ?? "",

          bytes: result.bytes,

          width: result.width ?? null,

          height: result.height ?? null,
        });
      },
    );

    uploadStream.end(file.buffer);
  });
};

/*
 * Image from a public https link (CSV inventory import). Cloudinary fetches
 * it, so our server never downloads user-supplied URLs. Only common image
 * formats are accepted.
 */
export const uploadUrlToCloudinary = async (
  url: string,
  options: TUploadOptions = {},
): Promise<TUploadResult> => {
  const result = await cloudinary.uploader.upload(url, {
    resource_type: "image",
    allowed_formats: ["jpg", "jpeg", "png", "webp", "avif"],
    timeout: 30_000,
    ...(options.folder && { folder: options.folder }),
  });

  return {
    secure_url: result.secure_url,
    public_id: result.public_id,
    resource_type: result.resource_type,
    format: result.format,
    bytes: result.bytes,
    width: result.width ?? null,
    height: result.height ?? null,
  };
};

/*
 * Best-effort delete (e.g. replaced avatar). Never throws.
 */
export const deleteFromCloudinary = async (
  publicId?: string | null,
  options: { type?: "upload" | "private"; resourceType?: string } = {},
) => {
  if (!publicId) return;

  try {
    await cloudinary.uploader.destroy(publicId, {
      ...(options.type && { type: options.type }),
      ...(options.resourceType && { resource_type: options.resourceType }),
      invalidate: true,
    });
  } catch (error) {
    console.error("Cloudinary delete failed:", error);
  }
};

/*
 * Short-lived download link for a private asset (verification documents).
 */
export const getPrivateDownloadUrl = (
  publicId: string,
  format: string,
  resourceType: string,
  expiresInSeconds = 10 * 60,
) =>
  cloudinary.utils.private_download_url(publicId, format, {
    resource_type: resourceType,
    type: "private",
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  });

// ============================================
// Direct browser uploads (post videos, Phase 3)
// ============================================

/*
 * Signed parameters for one upload from the browser straight to
 * Cloudinary (large videos never pass through the API). The folder is part
 * of the signature, so the upload can only land in that folder.
 */
export const signDirectUpload = (folder: string) => {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request(
    { folder, timestamp },
    config.cloudinary_api_secret,
  );

  return {
    cloudName: config.cloudinary_cloud_name,
    apiKey: config.cloudinary_api_key,
    folder,
    timestamp,
    signature,
  };
};

export type TCloudinaryVideo = {
  publicId: string;
  url: string;
  format: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  posterUrl: string;
};

/*
 * Reads an uploaded video's real details from Cloudinary (never trust the
 * browser's). null when it does not exist or is not a video.
 */
export const getCloudinaryVideo = async (
  publicId: string,
): Promise<TCloudinaryVideo | null> => {
  try {
    // media_metadata: without it the Admin API leaves out the duration
    const resource = await cloudinary.api.resource(publicId, {
      resource_type: "video",
      media_metadata: true,
    });

    return {
      publicId: resource.public_id,
      url: resource.secure_url,
      format: resource.format,
      bytes: resource.bytes,
      width: resource.width ?? null,
      height: resource.height ?? null,
      durationSeconds:
        typeof resource.duration === "number"
          ? Math.round(resource.duration)
          : null,
      // first frame as a JPG
      posterUrl: cloudinary.url(publicId, {
        resource_type: "video",
        format: "jpg",
        secure: true,
        transformation: [{ start_offset: 0 }],
      }),
    };
  } catch {
    return null;
  }
};
