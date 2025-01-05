import express from "express";
import { TinyCatch } from "@tinycatch/express";

const app = express();

app.use(express.json());

app.get("/api/v1/testerror", (req, res, next) => {
  throw new Error("This is a test error!");
});

const tc = new TinyCatch("e676db2d187b99001f4a1a76c37cd38e");

app.use(tc.errorHandler.bind(tc));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
