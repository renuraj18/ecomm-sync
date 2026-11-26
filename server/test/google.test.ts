import { describe, expect, it } from "vitest";
import { parseServiceAccount, privateKeyDer } from "../src/google.js";

async function makePem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

async function importable(der: ArrayBuffer): Promise<boolean> {
  await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return true;
}

describe("service account key", () => {
  it("reads the key as Google writes it", async () => {
    const pem = await makePem();
    const sa = parseServiceAccount(JSON.stringify({ client_email: "a@b.iam.gserviceaccount.com", private_key: pem }));
    expect(await importable(privateKeyDer(sa.private_key))).toBe(true);
  });

  it("reads a key whose line breaks were escaped twice", async () => {
    const pem = (await makePem()).replace(/\n/g, "\\n");
    expect(await importable(privateKeyDer(pem))).toBe(true);
  });

  it("reads a key file wrapped in quotes or stored as a JSON string", async () => {
    const json = JSON.stringify({ client_email: "a@b", private_key: await makePem() });
    expect(parseServiceAccount(`'${json}'`).client_email).toBe("a@b");
    expect(parseServiceAccount(JSON.stringify(json)).client_email).toBe("a@b");
  });

  it("explains what is wrong", () => {
    expect(() => parseServiceAccount("")).toThrow(/not set/);
    expect(() => parseServiceAccount("{")).toThrow(/one line/);
    expect(() => privateKeyDer("x")).toThrow(/incomplete/);
    expect(() => privateKeyDer("-----BEGIN RSA PRIVATE KEY-----\nAAA\n-----END RSA PRIVATE KEY-----")).toThrow(/old RSA/);
    expect(() => privateKeyDer("-----BEGIN PRIVATE KEY-----\n@@@\n-----END PRIVATE KEY-----")).toThrow(/changed or cut/);
  });
});
