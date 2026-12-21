const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { z } = require("zod");

const root = path.resolve(__dirname, "../../../..");
const source = fs.readFileSync(
  path.join(
    root,
    "packages/templates/nextjs/api-routes/(stripe)/checkout/route.ts",
  ),
  "utf8",
);
const registry = JSON.parse(
  fs.readFileSync(path.join(root, "public/tr/nextjs-stripe.json"), "utf8"),
);
const published = registry.files.find(
  (file) => file.target === "app/api/checkout/route.ts",
).content;
const validBody = {
  productCart: [{ name: "Pro", quantity: 1, amount: 1000 }],
  customer: { name: "Test", email: "test@example.com" },
  return_url: "https://example.com/done",
};

function loadHandler(code) {
  const calls = [];
  const mocks = {
    zod: { z },
    "next/server": { NextResponse: Response },
    "@/lib/stripe": {
      getStripe: () => ({
        checkout: {
          sessions: {
            create: async (options) => {
              calls.push(options);
              return { url: "https://example.com/checkout" };
            },
          },
        },
      }),
    },
  };
  const compiled = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exports = {};
  new Function("exports", "require", compiled)(exports, (name) => {
    assert.ok(name in mocks, `Unexpected import: ${name}`);
    return mocks[name];
  });
  return { post: exports.POST, calls };
}

test("published checkout route matches the source template", () => {
  assert.equal(published, source);
});

for (const [name, code] of [
  ["source", source],
  ["registry", published],
]) {
  test(`${name} accepts valid checkout requests and rejects invalid return URLs`, async () => {
    const { post, calls } = loadHandler(code);
    const request = (body) =>
      new Request("http://localhost/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const success = await post(request(validBody));
    assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), {
      url: "https://example.com/checkout",
    });
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].success_url,
      "https://example.com/done?status=success&session_id={CHECKOUT_SESSION_ID}",
    );

    const failure = await post(
      request({ ...validBody, return_url: "not-a-url" }),
    );
    assert.equal(failure.status, 400);
    assert.equal((await failure.json()).details[0].field, "return_url");
    assert.equal(calls.length, 1);
  });
}
