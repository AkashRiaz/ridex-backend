import express, { Application, Request } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { config } from "./app/config";
import { notFound } from "./app/middleware/notFound";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler";
import { globalRateLimiter } from "./app/middleware/rateLimiter";
import { AppRoutes } from "./app/routes";
import { AppError } from "./app/utils/AppError";
import httpStatus from "http-status";

const app: Application = express();

app.set("trust proxy", 1);

app.use(helmet());

/*
 * Payment gateways post the customer back (SSLCommerz form POST) and send
 * webhooks from their own origins. Those requests get no CORS headers
 * (nothing for a browser to read) but are not rejected either; the
 * payment service verifies them with the gateway.
 */
const GATEWAY_PATH =
  /^\/api\/v1\/payments\/(callback\/|webhooks\/|bkash\/callback)/;

app.use(
  cors((req, callback) => {
    if (GATEWAY_PATH.test(req.url ?? "")) {
      callback(null, { origin: false });
      return;
    }

    callback(null, {
      origin: (origin, originCallback) => {
        // Allow server-to-server requests (no Origin header) and whitelisted origins
        if (!origin || config.cors_origins.includes(origin)) {
          originCallback(null, true);
          return;
        }

        originCallback(
          new AppError(
            httpStatus.FORBIDDEN,
            `Origin ${origin} is not allowed by CORS`,
          ),
        );
      },
      credentials: true,
    });
  }),
);

// the raw bytes are kept for webhook signature checks (req.rawBody)
const keepRawBody = (req: Request, _res: unknown, buffer: Buffer) => {
  req.rawBody = buffer;
};

app.use(express.json({ limit: "1mb", verify: keepRawBody }));
app.use(
  express.urlencoded({ extended: true, limit: "1mb", verify: keepRawBody }),
);
app.use(cookieParser());

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "success",
    message: "Health check successful",
  });
});

app.get("/", (_req, res) => {
  res.status(200).json({
    status: "success",
    message: `Welcome to the ${config.app_name} API`,
  });
});

app.use("/api/v1", globalRateLimiter, AppRoutes);

app.use(notFound);
app.use(globalErrorHandler);

export default app;
