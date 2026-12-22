export const onRequestGet: PagesFunction = async () => {
  return Response.json({ ok: true, service: 'peak-roll-pages' });
};
