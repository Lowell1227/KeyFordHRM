/** Local persistence fixtures only: capabilities are supplied explicitly by each spec actor. */
export function moduleActorFixture(actor: any) {
  return { name: 'Synthetic operator', deptId: null, canViewAll: false, isAssessorOnly: false,
    status: 'active', accountType: 'employee', accountAccessState: 'enabled', authVersion: 0, loginMode: 'formal',
    deletedAt: null, archivedAt: null, ...actor };
}
const registered = Symbol('explicit module actor fixtures');
export function withModuleActors<T>(client: T, actors: any[] | (() => any[])): T {
  const tx = client as any;
  if (tx[registered]) return client;
  const original = tx.user?.findUnique;
  tx.user = { ...tx.user, findUnique: jest.fn((query: any) => {
    const list = typeof actors === 'function' ? actors() : actors;
    const actor = list.find(actor => actor.id === query.where.id);
    return actor ? Promise.resolve(moduleActorFixture(actor)) : original?.(query);
  }) };
  tx[registered] = true;
  return client;
}
