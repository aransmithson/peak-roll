interface Env {
  GAME_ROOMS: DurableObjectNamespace;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const code = String(context.params.code || 'ROOM').toUpperCase().slice(0, 12);
  const id = context.env.GAME_ROOMS.idFromName(code);
  const stub = context.env.GAME_ROOMS.get(id);

  const forwardUrl = new URL(context.request.url);
  forwardUrl.searchParams.set('code', code);

  return stub.fetch(new Request(forwardUrl.toString(), context.request));
};
