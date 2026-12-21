import { createNotesHandler } from "./server";

const handler = createNotesHandler();

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
