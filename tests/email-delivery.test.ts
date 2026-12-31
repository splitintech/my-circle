import { EmailCodeIdentity } from "../src/identity/email-code";
import { codeRelay } from "../src/identity/code-relay";

const email = "reader@example.test";
const label = "review";
const options = { secret: "test-only-secret", directory: [email] };

it("acknowledges only the most recent delivered code when replies arrive out of order", async () => {
  const receipts: Array<{ code: string; accept: () => void }> = [];
  const identity = new EmailCodeIdentity({
    ...options,
    deliverCode: ({ code }) => new Promise<void>((accept) => { receipts.push({ code, accept }); }),
  });
  const first = identity.requestCode(label, email);
  const second = identity.requestCode(label, email);
  expect(identity.verifyCode(label, email, receipts[1].code)).toBeNull();
  receipts[1].accept();
  await second;
  receipts[0].accept();
  await first;
  expect(identity.verifyCode(label, email, receipts[1].code)).toEqual({ email });
  expect(identity.verifyCode(label, email, receipts[0].code)).toBeNull();
});

it("returns an actionable failure when a delivery cannot be confirmed", async () => {
  let attempted = "";
  const identity = new EmailCodeIdentity({
    ...options,
    deliverCode: async ({ code }) => { attempted = code; throw new Error("private relay detail"); },
  });
  const response = await identity.start({ label, next: "/", method: "POST", body: new URLSearchParams({ email }), query: new URLSearchParams() });
  expect(response).toMatchObject({ type: "html", status: 503 });
  expect(JSON.stringify(response)).not.toContain("private relay detail");
  expect(identity.verifyCode(label, email, attempted)).toBeNull();
});

it("requires an explicitly configured delivery endpoint for CLI codes", async () => {
  const deliver = codeRelay();
  await expect(deliver({ email, label, code: "fixture" })).rejects.toThrow("not configured");
  expect(() => codeRelay("http://mail.example.test")).toThrow("HTTPS");
});
