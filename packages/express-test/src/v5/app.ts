import express from "express";
import { TinyCatch } from "@tinycatch/express";

const app = express();

app.use(express.json());

TinyCatch.init("e676db2d187b99001f4a1a76c37cd38e");

app.get("/fake-error", async (req, res, next) => {
  try {
    throw new Error("This is a test error!");
  } catch (error) {
    next(error);
  }
});

app.use(TinyCatch.errorHandler);

export default app;
