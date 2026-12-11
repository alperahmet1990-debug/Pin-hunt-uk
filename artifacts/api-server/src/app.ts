import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import sharedListRouter from "./routes/shared-list";
import { captureEbayRawBody } from "./routes/ebay-deletion";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
// captureEbayRawBody keeps the exact bytes for the eBay deletion endpoint only (signature check).
app.use(express.json({ limit: '20mb', verify: captureEbayRawBody }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Public ISO / For Trade list pages (#147) live outside /api: /u/<username>/<list>.
app.use(sharedListRouter);
app.use("/api", router);

export default app;
