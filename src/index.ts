import { createServer } from "http";
import { env } from "./config/env.js";
import { connectDB } from "./config/db.js";
import { createApp } from "./app.js";
import { initSocket } from "./socket/index.js";

const httpServer = createServer(createApp());
initSocket(httpServer);

async function startServer() {
  await connectDB();
  httpServer.listen(env.PORT, () => {
    console.log(`Server running on http://localhost:${env.PORT}`);
  });
}

startServer();
