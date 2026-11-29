import multer from "multer";
import httpStatus from "http-status";
import { config } from "../config";
import { AppError } from "../utils/AppError";

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "application/pdf",
];

const storage = multer.memoryStorage();

export const upload = multer({
  storage: storage,
  limits: {
    fileSize: config.max_upload_size_mb * 1024 * 1024,
    files: 20,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(
        new AppError(
          httpStatus.UNSUPPORTED_MEDIA_TYPE,
          `File type ${file.mimetype} is not allowed`,
        ),
      );
      return;
    }

    cb(null, true);
  },
});

// ============================================
// CSV (dealer inventory import)
// ============================================

export const CSV_MAX_SIZE_BYTES = 1024 * 1024;

// browsers and spreadsheet apps send CSV under several types
const CSV_MIME_TYPES = [
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
];

export const uploadCsv = multer({
  storage: storage,
  limits: { fileSize: CSV_MAX_SIZE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const isCsvName = file.originalname.toLowerCase().endsWith(".csv");

    if (!isCsvName || !CSV_MIME_TYPES.includes(file.mimetype)) {
      cb(
        new AppError(
          httpStatus.UNSUPPORTED_MEDIA_TYPE,
          "Upload a .csv file (save the spreadsheet as CSV UTF-8)",
        ),
      );
      return;
    }

    cb(null, true);
  },
});
