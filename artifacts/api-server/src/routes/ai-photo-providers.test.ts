import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../app";
import { activeAiPhotoProviders, AI_PHOTO_PROVIDER_IDS } from "../services/aiPhotoProviders";

// #1174: the consent names what the server's own settings switch on.
const GOOGLE = JSON.stringify({ project_id: "p", client_email: "sa@p.iam", private_key: "k" });
const ALL_ON = {
  OPENAI_API_KEY: "sk-test",
  GOOGLE_APPLICATION_CREDENTIALS_JSON: GOOGLE,
  PICTURE_INDEX_ENABLED: "true",
  SCAN_PICTURE_SEARCH: "true",
  PIXIAN_API_ID: "id",
  PIXIAN_API_SECRET: "secret",
} as NodeJS.ProcessEnv;

describe("activeAiPhotoProviders", () => {
  it("lists every provider, in display order, when all are on", () => {
    expect(activeAiPhotoProviders(ALL_ON)).toEqual([...AI_PHOTO_PROVIDER_IDS]);
  });

  it("lists nothing on a bare server", () => {
    expect(activeAiPhotoProviders({} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it("Vision needs readable Google credentials", () => {
    expect(activeAiPhotoProviders({ ...ALL_ON, GOOGLE_APPLICATION_CREDENTIALS_JSON: "not json" })).not.toContain("google_vision");
  });

  it("Vertex needs the picture index and a collector path using it", () => {
    expect(activeAiPhotoProviders({ ...ALL_ON, SCAN_PICTURE_SEARCH: "false" })).not.toContain("google_vertex_ai");
    expect(activeAiPhotoProviders({ ...ALL_ON, PICTURE_INDEX_ENABLED: "false" })).not.toContain("google_vertex_ai");
    // Collector board scans search the index without SCAN_PICTURE_SEARCH.
    expect(activeAiPhotoProviders({ ...ALL_ON, SCAN_PICTURE_SEARCH: "", BOARD_SCAN_COLLECTOR_ENABLED: "true" })).toContain("google_vertex_ai");
  });

  it("SCAN_ALWAYS_COMPARE adds no provider", () => {
    expect(activeAiPhotoProviders({ OPENAI_API_KEY: "sk", SCAN_ALWAYS_COMPARE: "true" } as NodeJS.ProcessEnv)).toEqual(["openai"]);
  });

  it("Pixian needs both keys and is off in production test mode", () => {
    expect(activeAiPhotoProviders({ ...ALL_ON, PIXIAN_API_SECRET: "" })).not.toContain("pixian");
    expect(activeAiPhotoProviders({ ...ALL_ON, NODE_ENV: "production", PIXIAN_TEST_MODE: "true" })).not.toContain("pixian");
  });
});

describe("GET /api/ai-photo-providers", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is public and returns ids only, never keys", async () => {
    for (const [k, v] of Object.entries(ALL_ON)) vi.stubEnv(k, v as string);
    const res = await request(app).get("/api/ai-photo-providers");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ providers: [...AI_PHOTO_PROVIDER_IDS] });
    expect(res.text).not.toContain("sk-test");
    expect(res.text).not.toContain("secret");
    expect(res.text).not.toContain("private_key");
  });
});
