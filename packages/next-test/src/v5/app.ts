import express from "express";
import { TinyCatch } from "@tinycatch/express/dist/index.mjs";

const app = express();

app.use(express.json());

TinyCatch.init("e676db2d187b99001f4a1a76c37cd38e");

app.get("/fake-error", async (req, res) => {
  throw Error("This is a test error!");
});

app.use(TinyCatch.errorHandler);

export default app;
