import { afterEach, describe, expect, it, vi } from "vitest";
import { pictureQueueIdle, queuePublishedPicture, setQueueDepsForTests } from "./queue";

const ref = (n = 1, url = `https://cdn.test/pin-catalogue/p${n}/c.jpg`) => ({ pin_image_id: `img-${n}`, pin_id: `pin-${n}`, image_url: url });
const base = () => ({
  configured: () => true,
  download: vi.fn(async () => Buffer.from("x")),
  embed: vi.fn(async () => [0.1, 0.2]),
  save: vi.fn(async () => {}),
  sleep: vi.fn(async () => {}),
  rate: () => 120,
});

afterEach(() => setQueueDepsForTests(null));

describe("publish picture queue", () => {
  it("describes a published photo once and saves it against its pin image", async () => {
    const d = base();
    setQueueDepsForTests(d);
    queuePublishedPicture(ref(1));
    queuePublishedPicture(ref(2));
    queuePublishedPicture(ref(2)); // duplicate while waiting
    await pictureQueueIdle();
    expect(d.embed).toHaveBeenCalledTimes(2);
    expect(d.save).toHaveBeenCalledWith(ref(2), [0.1, 0.2]);
  });

  it("does nothing when the picture index isn't configured", async () => {
    const d = { ...base(), configured: () => false };
    setQueueDepsForTests(d);
    queuePublishedPicture(ref());
    await pictureQueueIdle();
    expect(d.download).not.toHaveBeenCalled();
  });

  it("paces jobs to the per-minute rate", async () => {
    const d = base();
    setQueueDepsForTests(d);
    queuePublishedPicture(ref(1));
    queuePublishedPicture(ref(2));
    queuePublishedPicture(ref(3));
    await pictureQueueIdle();
    expect(d.embed).toHaveBeenCalledTimes(3);
    expect(d.sleep.mock.calls).toEqual([[500], [500]]);
  });

  it("records a failure and never throws, then carries on", async () => {
    const d = base();
    d.embed.mockRejectedValueOnce(new Error("Vertex 500"));
    setQueueDepsForTests(d);
    expect(() => { queuePublishedPicture(ref(1)); queuePublishedPicture(ref(2)); }).not.toThrow();
    await pictureQueueIdle();
    expect(d.save).toHaveBeenNthCalledWith(1, ref(1), null, "Vertex 500");
    expect(d.save).toHaveBeenNthCalledWith(2, ref(2), [0.1, 0.2]);
  });

  it("survives the database failing to save", async () => {
    const d = base();
    d.save.mockRejectedValue(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setQueueDepsForTests(d);
    queuePublishedPicture(ref());
    await pictureQueueIdle();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
