import { buildApp } from "./app";

const { app, context } = buildApp();

async function start() {
  context.scheduler.start(context.db.getSettings().runTimeHst);

  try {
    await app.listen({
      host: context.config.host,
      port: context.config.port
    });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

start();
