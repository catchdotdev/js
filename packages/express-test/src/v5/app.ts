import express from "express";
import { Catch } from "@catch.dev/express";

const app = express();

app.use(express.json());

Catch.init("test-key");

app.get("/fake-error", async (req, res, next) => {
  try {
    throw new Error("This is a test error!");
  } catch (error) {
    next(error);
  }
});

// A signed-in user's request that fails.
app.get("/users/:id/orders", (req, res, next) => {
  Catch.identify(res, `user-${req.params.id}`);
  next(new Error("orders lookup failed"));
});

// The app saying no: not an error to report.
app.get("/missing", (req, res, next) => {
  next(Object.assign(new Error("No such thing"), { status: 404 }));
});

app.get("/not-an-error", (req, res, next) => {
  next("something went wrong");
});

app.use(Catch.errorHandler);

// The app's own error handler still decides what the client sees.
app.use(
  (
    err: any,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    res.status(err?.status ?? 500).json({ error: "handled by the app" });
  },
);

export default app;
