// Moves the real clock by SHIFT_DAYS. A test that mocks Date.now keeps its own time.
const off = Number(process.env.SHIFT_DAYS) * 86400_000;
const now = Date.now.bind(Date);
const R = Date;
R.now = () => now() + off;
globalThis.Date = new Proxy(R, {
  construct: (t, a, n) => Reflect.construct(t, a.length ? a : [t.now()], n),
});
