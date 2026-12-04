import { describe, expect, it } from "vitest";
import {
  runCreative,
  runCreativeStage,
  emptyCreativeProgress,
  creativeRevisionProgress,
  sanitizeHtml,
  extractHtmlDocument,
  pruneUnknownPriceRows,
  enforceFlyerFacts,
  buildImagePrompt,
  insertHeroImage,
  extractBriefContact,
  HERO_IMAGE_MARKER,
  CREATIVE_MODEL_BUDGET_USD,
  type CreativeProgress,
  type CreativeFacts,
} from "./creative.js";
import type { OpenAIReply } from "./openai.js";
import type { ImageResult } from "./images.js";

/**
 * Fake chat keyed on the role in the prompt. The build replies are
 * generated from the facts in the prompt, so a different brief really
 * does produce different work — the same way the live run does.
 */
function fakeChat(script: Record<string, string | ((prompt: string) => string)>) {
  const calls: { model: string; prompt: string }[] = [];
  const chat = async (input: { model: string; messages: { role: string; content: string }[]; maxTokens?: number }): Promise<OpenAIReply> => {
    const prompt = input.messages.map((m) => m.content).join("\n");
    calls.push({ model: input.model, prompt });
    const key = Object.keys(script).find((k) => prompt.includes(k)) ?? "default";
    const entry = script[key] ?? script.default ?? "";
    const text = typeof entry === "function" ? entry(prompt) : entry;
    return { model: input.model, text, usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, costUsd: 0.001 };
  };
  return { chat, calls };
}

const businessNameFromPrompt = (prompt: string): string => {
  const m = prompt.match(/"businessName":\s*"([^"]*)"/) ?? prompt.match(/Business: ([^\n]+)/);
  return m?.[1]?.trim() || "The Business";
};

const ADA_FACTS = JSON.stringify({
  businessName: "Ada's Kitchen",
  whatItDoes: "Home cooking and catering in Lekki, Lagos",
  services: ["Jollof rice", "Small chops", "Catering for parties"],
  prices: [
    { item: "Jollof rice", price: "₦2,500", listed: true },
    { item: "Small chops", price: "price not listed", listed: false },
  ],
  contact: "WhatsApp 0803 123 4567, Lekki Phase 1",
  colours: "",
  notes: "",
});

const websiteDeps = () => {
  const { chat, calls } = fakeChat({
    "You are Designer, reading": ADA_FACTS,
    "You are Designer, building": (prompt) => {
      const name = businessNameFromPrompt(prompt);
      return `<!DOCTYPE html><html><head><style>body{background:#FBF9F4;color:#13271C}.hero img{width:100%;border-radius:16px}.card{border:1px solid #E8E4D8;border-radius:12px;padding:16px}</style></head><body><header class="hero">${HERO_IMAGE_MARKER}<h1>${name}</h1><p>Home cooking and catering in Lekki, Lagos</p><p><a href="https://wa.me/2348031234567">WhatsApp 0803 123 4567</a></p></header><section><h2>What we serve</h2><div class="card"><h3>Jollof rice</h3><p>₦2,500</p></div><div class="card"><h3>Small chops</h3><p>price not listed</p></div><div class="card"><h3>Catering for parties</h3></div></section><section><h2>Hours</h2><p>Lekki Phase 1</p></section><section><h2>Call and order</h2><p><a href="https://wa.me/2348031234567">WhatsApp 0803 123 4567</a></p></section></body></html>`;
    },
    "You are Analyst": "Jollof rice ₦2,500 — in the facts. Small chops price not listed — fine. WhatsApp 0803 123 4567 — in the facts. ALL FACTS CHECK OUT",
    "You are Auditor": "PASS\nThe website only uses facts from the brief.",
    "asked for fixes": (prompt) => {
      const name = businessNameFromPrompt(prompt);
      return `<!DOCTYPE html><html><head><style>body{background:#FBF9F4;color:#13271C}.hero img{width:100%;border-radius:16px}</style></head><body><header class="hero"><h1>${name}</h1><p>Home cooking and catering in Lekki, Lagos</p></header><section><h2>What we serve</h2><ul><li>Jollof rice — ₦2,500</li><li>Small chops — price not listed</li><li>Catering for parties</li></ul></section><p>Lekki Phase 1, Lagos</p></body></html>`;
    },
  });
  return { chat, calls };
};

const flyerDeps = () => {
  const { chat, calls } = fakeChat({
    "You are Designer, reading": ADA_FACTS,
    "You are Designer, making": (prompt) => {
      const name = businessNameFromPrompt(prompt);
      return `<!DOCTYPE html><html><head><style>body{background:#FBF9F4;color:#13271C}</style></head><body><h1>${name}</h1><p>Home cooking and catering in Lekki</p><table><tr><td>Jollof rice</td><td>₦2,500</td></tr><tr><td>Small chops</td><td>price not listed</td></tr></table><p>Order on WhatsApp 0803 123 4567</p></body></html>`;
    },
    "You are Analyst": "Jollof rice ₦2,500 — in the facts. Small chops price not listed — fine. ALL FACTS CHECK OUT",
    "You are Auditor": "PASS\nThe flyer only uses facts from the brief.",
  });
  return { chat, calls };
};

const slideshowDeps = () => {
  const { chat, calls } = fakeChat({
    "You are Producer, reading": ADA_FACTS,
    "You are Producer, putting together": (prompt) => {
      const name = businessNameFromPrompt(prompt);
      return JSON.stringify({
        slides: [
          { title: `Real food from ${name}`, text: "Home cooking in Lekki, made fresh every day." },
          { title: "What we cook", text: "Jollof rice, small chops, and catering for parties." },
          { title: "Our food", text: "Jollof rice, small chops, catering for your party." },
          { title: "Prices", text: "Jollof rice ₦2,500. Small chops — price not listed." },
          { title: "Order now", text: "WhatsApp 0803 123 4567, Lekki Phase 1." },
        ],
      });
    },
    "You are Analyst": "Jollof rice ₦2,500 — in the facts. Small chops price not listed — fine. ALL FACTS CHECK OUT",
    "You are Auditor": "PASS\nThe slideshow only uses facts from the brief.",
  });
  return { chat, calls };
};

describe("runCreative — website (fake models)", () => {
  it("reads the brief, builds a real page from it, checks it, and delivers", async () => {
    const { chat, calls } = websiteDeps();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500, small chops, catering for parties. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain("Ada's Kitchen");
    expect(result.html).toContain("Jollof rice");
    expect(result.html).toContain("₦2,500");
    expect(result.html).toContain("price not listed");
    expect(result.html).toContain("0803 123 4567");
    expect(result.html).not.toContain("<script");
    expect(result.facts?.businessName).toBe("Ada's Kitchen");
    expect(result.steps.map((s) => s.agent)).toEqual(["Designer", "Designer", "Analyst", "Auditor", "Messenger"]);
    // Auditor runs on a different model from the Designer.
    const designerModel = calls.find((c) => c.prompt.includes("You are Designer, building"))?.model;
    const auditorModel = calls.find((c) => c.prompt.includes("You are Auditor"))?.model;
    expect(designerModel).not.toBe(auditorModel);
    expect(result.totalCostUsd).toBeLessThan(CREATIVE_MODEL_BUDGET_USD);
    expect(result.totalCostUsd).toBeGreaterThan(0);
  });

  it("a different brief produces a different website", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": JSON.stringify({
        businessName: "Bola's Braids",
        whatItDoes: "Hair braiding in Yaba",
        services: ["Knotless braids", "Cornrows"],
        prices: [{ item: "Knotless braids", price: "₦15,000", listed: true }],
        contact: "Call 0805 987 6543, Yaba",
        colours: "",
        notes: "",
      }),
      "You are Designer, building": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return `<!DOCTYPE html><html><head><style>body{color:#13271C}</style></head><body><h1>${name}</h1><p>Hair braiding in Yaba</p><p>Knotless braids — ₦15,000</p><p>Call 0805 987 6543</p></body></html>`;
      },
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nOnly facts from the brief.",
    });
    const result = await runCreative(
      { brief: "A one-page website for Bola's Braids in Yaba — knotless braids ₦15,000, cornrows. Call 0805 987 6543.", jobType: "website" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain("Bola's Braids");
    expect(result.html).toContain("₦15,000");
    expect(result.html).not.toContain("Ada's Kitchen");
    expect(result.html).not.toContain("Jollof rice");
  });

  it("refuses honestly when the brief says nothing usable", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": JSON.stringify({
        businessName: "", whatItDoes: "", services: [], prices: [], contact: "", colours: "", notes: "no usable facts in the brief",
      }),
    });
    const result = await runCreative({ brief: "do something nice", jobType: "website" }, { chat });
    expect(result.status).toBe("refused");
    expect(result.html).toBe("");
    expect(result.reason).toMatch(/did not say what the business is/);
  });

  it("revises once when the Auditor says FIX, then delivers", async () => {
    let auditorCalls = 0;
    const { chat } = websiteDeps();
    const countingChat = async (input: Parameters<typeof chat>[0]) => {
      if (input.messages[0].content.includes("You are Auditor")) {
        auditorCalls += 1;
        if (auditorCalls === 1) {
          return { model: input.model, text: "FIX\nThe website needs the address shown near the contact.", usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, costUsd: 0.001 };
        }
        return { model: input.model, text: "PASS\nFixed.", usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, costUsd: 0.001 };
      }
      return chat(input);
    };
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat: countingChat },
    );
    expect(result.status).toBe("delivered");
    expect(result.revisions).toBe(1);
    expect(auditorCalls).toBe(2);
  });

  it("refuses instead of spending past the $1.00 cap", async () => {
    const { chat, calls } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, building": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return `<!DOCTYPE html><html><body><h1>${name}</h1><p>Home cooking in Lekki</p></body></html>`;
      },
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nFine.",
    });
    // Every call costs $1.10 — past the cap on the first call's worst case.
    const expensiveChat = async (input: Parameters<typeof chat>[0]): Promise<OpenAIReply> => {
      const reply = await chat(input);
      return { ...reply, costUsd: 1.1, usage: { promptTokens: 100000, completionTokens: 100000, totalTokens: 200000 } };
    };
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki.", jobType: "website" },
      { chat: expensiveChat },
    );
    expect(result.status).toBe("refused");
    expect(result.reason).toMatch(/\$1\.00/);
    // It stopped after the one call that overspent — it did not keep going.
    expect(calls.length).toBe(1);
  });
});

describe("runCreative — flyers (fake models)", () => {
  it("builds a printable flyer with prices from the brief, and 'price not listed' where the brief gave none", async () => {
    const { chat } = flyerDeps();
    const result = await runCreative(
      { brief: "A flyer for Ada's Kitchen — jollof rice ₦2,500, small chops (no price yet). WhatsApp 0803 123 4567.", jobType: "flyers" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain("Ada's Kitchen");
    expect(result.html).toContain("₦2,500");
    expect(result.html).toContain("price not listed");
    expect(result.html).not.toContain("<script");
    expect(result.steps.map((s) => s.agent)).toEqual(["Designer", "Designer", "Analyst", "Auditor", "Messenger"]);
  });

  it("drops an invented price row even when the model writes one", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, making": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return `<!DOCTYPE html><html><body><h1>${name}</h1><table><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody><tr><td>Jollof rice</td><td>₦2,500</td></tr><tr><td>Small chops</td><td>price not listed</td></tr></tbody><tfoot><tr><td>Special Offers</td><td>price not listed</td></tr></tfoot></table></body></html>`;
      },
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nFine.",
    });
    const result = await runCreative(
      { brief: "A flyer for Ada's Kitchen — jollof rice ₦2,500, small chops (no price yet). WhatsApp 0803 123 4567.", jobType: "flyers" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain("Jollof rice");
    expect(result.html).toContain("Small chops");
    expect(result.html).not.toContain("Special Offers");
  });
});

describe("runCreative — upgraded flyers (generatorVersion 2)", () => {
  it("renders opening hours and a full street address on their own lines, in full", async () => {
    const hours = "Open Monday to Saturday, 8am to 8pm";
    const location = "14 Adeniran Ogunsanya Street, Surulere, Lagos";
    const { chat, calls } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, making a refined flyer": () =>
        JSON.stringify({
          headline: "Fresh home cooking, delivered",
          subheading: "Warm, homely Nigerian meals made daily and delivered across Lagos.",
          hours,
          location,
          accent: "#742F3E",
          background: "#FDF6E3",
        }),
      "You are Analyst": JSON.stringify({ verdict: "PASS", issues: [] }),
      "You are Auditor": JSON.stringify({ verdict: "PASS", issues: [] }),
    });
    let p: CreativeProgress = {
      ...emptyCreativeProgress("A flyer for Ada's Kitchen — jollof rice ₦2,500. WhatsApp 0803 123 4567.", "flyers"),
      generatorVersion: 2,
    };
    while (p.status === "in-progress" && p.stage !== 0) {
      // Progress survives a JSON round-trip (this is how it is stored
      // between stages on the server).
      p = JSON.parse(JSON.stringify(p)) as CreativeProgress;
      p = await runCreativeStage(p, { chat, image: async () => null });
    }
    expect(p.status, `reason: ${p.reason ?? "(none)"}`).toBe("delivered");
    expect(p.designSvg).toContain("<svg");
    // Hours and location each get their own line: the full address
    // survives, unlike the old single details line that cut it.
    expect(p.designSvg).toContain(hours);
    expect(p.designSvg).toContain(location);
    // The Auditor prompt carries the tolerance rules: named colours accept
    // reasonable hex renderings, and no extra required phrases are invented
    // beyond the brief.
    const auditorPrompt = calls.find((c) => c.prompt.includes("You are Auditor"))?.prompt ?? "";
    expect(auditorPrompt).toContain("accept any reasonable rendering of the named colours");
    expect(auditorPrompt).toContain("#800000 or #742F3E for burgundy");
    expect(auditorPrompt).toContain("Do not invent extra required phrases that are not in the brief");
    expect(auditorPrompt).toContain("do not count a phrase as missing when it appears inside the present contact line");
    expect(auditorPrompt).toContain("not writing quality");
    expect(auditorPrompt).toContain("are notes, not failures, when the information itself is there");
  });

  it("delivers a flyer whose headline is at the schema limit, with hours and location intact", async () => {
    const headline = "Fresh home cooking, delivered fast every single day of the week without any delay at all today.";
    expect(headline.length).toBeLessThanOrEqual(100);
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, making a refined flyer": () =>
        JSON.stringify({
          headline,
          subheading: "Warm, homely Nigerian meals made daily and delivered across Lagos.",
          hours: "Monday to Saturday, 8am to 9pm",
          location: "Lekki Phase 1, Lagos",
          accent: "#742F3E",
          background: "#FDF6E3",
        }),
      "You are Analyst": JSON.stringify({ verdict: "PASS", issues: [] }),
      "You are Auditor": JSON.stringify({ verdict: "PASS", issues: [] }),
    });
    let p: CreativeProgress = {
      ...emptyCreativeProgress("A flyer for Ada's Kitchen — jollof rice ₦2,500. WhatsApp 0803 123 4567.", "flyers"),
      generatorVersion: 2,
    };
    while (p.status === "in-progress" && p.stage !== 0) {
      p = JSON.parse(JSON.stringify(p)) as CreativeProgress;
      p = await runCreativeStage(p, { chat, image: async () => null });
    }
    expect(p.status, `reason: ${p.reason ?? "(none)"}`).toBe("delivered");
    // The headline is the model's own wording, so it may wrap or shrink;
    // the hours and location are facts and survive in full.
    expect(p.designSvg).toContain("Fresh home cooking");
    expect(p.designSvg).toContain("Monday to Saturday, 8am to 9pm");
    expect(p.designSvg).toContain("Lekki Phase 1, Lagos");
  });

  it("takes the contact from the brief's labelled line when the model reads the wrong field", async () => {
    const brief = [
      "Customer brief",
      "Business name: Fresh Cuts Barbershop",
      "Contact to show: Call or WhatsApp us today for pricing and delivery, 0803 123 4567",
      "Who is it for?: Men and boys in Surulere",
      "What should people do?: Walk in or book on WhatsApp, open Monday to Saturday 8am to 8pm",
      "Brand colours and style: Burgundy and cream, bold and clean",
      "Requested work and confirmed facts:",
      "A flyer for my barbershop — haircut ₦3,000, beard trim ₦1,500. Open Monday to Saturday, 8am to 8pm. 14 Adeniran Ogunsanya Street, Surulere, Lagos.",
    ].join("\n");
    // The model reads the contact from "What should people do?" instead
    // of the labelled contact line — the live failure, replayed here.
    const misreadFacts = JSON.stringify({
      businessName: "Fresh Cuts Barbershop",
      whatItDoes: "Barbershop for men and boys in Surulere",
      services: ["Haircut", "Beard trim"],
      prices: [
        { item: "Haircut", price: "₦3,000", listed: true },
        { item: "Beard trim", price: "₦1,500", listed: true },
      ],
      contact: "Walk in or book on WhatsApp, 0803 123 4567",
      colours: "Burgundy and cream",
      notes: "Open Monday to Saturday, 8am to 8pm. 14 Adeniran Ogunsanya Street, Surulere, Lagos.",
    });
    const { chat } = fakeChat({
      "You are Designer, reading": misreadFacts,
      "You are Designer, making a refined flyer": () =>
        JSON.stringify({
          headline: "Sharp cuts, no long wait",
          subheading: "A barbershop for men and boys in Surulere.",
          hours: "Open Monday to Saturday, 8am to 8pm",
          location: "14 Adeniran Ogunsanya Street, Surulere, Lagos",
          accent: "#742F3E",
          background: "#FDF6E3",
        }),
      "You are Analyst": JSON.stringify({ verdict: "PASS", issues: [] }),
      "You are Auditor": JSON.stringify({ verdict: "PASS", issues: [] }),
    });
    let p: CreativeProgress = {
      ...emptyCreativeProgress(brief, "flyers"),
      generatorVersion: 2,
    };
    while (p.status === "in-progress" && p.stage !== 0) {
      p = JSON.parse(JSON.stringify(p)) as CreativeProgress;
      p = await runCreativeStage(p, { chat, image: async () => null });
    }
    expect(p.status, `reason: ${p.reason ?? "(none)"}`).toBe("delivered");
    expect(p.facts?.contact).toBe("Call or WhatsApp us today for pricing and delivery, 0803 123 4567");
    // The contact wraps across two lines in the artwork, so check the
    // visible text, not one unbroken string.
    const visible = (p.designSvg ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(visible).toContain("Call or WhatsApp us today for pricing and delivery, 0803 123 4567");
    expect(p.designSvg).not.toContain("Walk in or book on WhatsApp");
  });

  it("corrects the contact from the brief's labelled line when reusing facts already read", async () => {
    const brief = "Customer brief\nContact to show: Call or WhatsApp us today for pricing and delivery, 0803 123 4567\nRequested work and confirmed facts:\nA flyer for Fresh Cuts Barbershop.";
    const wrongFacts: CreativeFacts = {
      businessName: "Fresh Cuts Barbershop",
      whatItDoes: "Barbershop",
      services: ["Haircut"],
      prices: [{ item: "Haircut", price: "₦3,000", listed: true }],
      contact: "Walk in or book on WhatsApp, 0803 123 4567",
      colours: "Burgundy and cream",
      notes: "",
    };
    let p: CreativeProgress = {
      ...emptyCreativeProgress(brief, "flyers"),
      generatorVersion: 2,
      facts: wrongFacts,
    };
    p = await runCreativeStage(p, {
      chat: async () => {
        throw new Error("no model call expected — the facts are reused");
      },
      image: async () => null,
    });
    expect(p.facts?.contact).toBe("Call or WhatsApp us today for pricing and delivery, 0803 123 4567");
    expect(p.stage).toBe(6);
  });
});

describe("extractBriefContact", () => {
  it("reads the labelled contact line and ignores a freehand brief", () => {
    expect(extractBriefContact("Customer brief\nContact to show: Call or WhatsApp us today, 0803 123 4567\nWhat should people do?: Walk in")).toBe(
      "Call or WhatsApp us today, 0803 123 4567",
    );
    expect(extractBriefContact("A flyer for Ada's Kitchen. WhatsApp 0803 123 4567.")).toBeNull();
    expect(extractBriefContact("Contact to show:   \nBusiness: X")).toBeNull();
    expect(extractBriefContact("contact to show: call 0803 123 4567")).toBe("call 0803 123 4567");
  });
});

describe("runCreative — upgraded promos (generatorVersion 2)", () => {
  it("trims slide text the video frame cannot draw and delivers instead of shipping an unexportable promo", async () => {
    const longText =
      "Fresh hot home cooking delivered fast to your door across Lagos and its environs every single week of the year. We cook every morning and deliver the same day with love and care, and our customers keep coming back for the taste of home. We cook every morning and deliver the same day with love and care, and our customers keep coming back for the taste of home. including weekends, public holidays and late-night orders.";
    const { chat } = fakeChat({
      "You are Producer, reading": ADA_FACTS,
      "You are Producer, putting together": () =>
        JSON.stringify({
          slides: [
            { title: "Real food from Ada's Kitchen", text: "Home cooking in Lekki, made fresh every day." },
            { title: "Fresh hot home cooking, delivered", text: longText },
            { title: "What we cook", text: "Jollof rice, small chops, and catering for parties." },
            { title: "Prices", text: "Jollof rice ₦2,500. Small chops — price not listed." },
            { title: "Order now", text: "WhatsApp 0803 123 4567, Lekki Phase 1." },
          ],
        }),
      "You are Analyst": JSON.stringify({ verdict: "PASS", issues: [] }),
      "You are Auditor": JSON.stringify({ verdict: "PASS", issues: [] }),
    });
    let p: CreativeProgress = {
      ...emptyCreativeProgress("A promo video for Ada's Kitchen — jollof rice ₦2,500. WhatsApp 0803 123 4567.", "promo-video"),
      generatorVersion: 2,
    };
    while (p.status === "in-progress" && p.stage !== 0) {
      p = JSON.parse(JSON.stringify(p)) as CreativeProgress;
      p = await runCreativeStage(p, { chat, image: async () => null });
    }
    expect(p.status, `reason: ${p.reason ?? "(none)"}`).toBe("delivered");
    expect(p.slides).toHaveLength(5);
    // The over-long slide is trimmed to the frame's real budget: the useful
    // start survives, the overflowing tail does not.
    expect(p.slides[1].text.startsWith("Fresh hot home cooking")).toBe(true);
    expect(p.slides[1].text).not.toContain("public holidays");
    // Fitting slides are untouched, word for word.
    expect(p.slides[2].text).toBe("Jollof rice, small chops, and catering for parties.");
    expect(p.slides[4].text).toBe("WhatsApp 0803 123 4567, Lekki Phase 1.");
  });
});

describe("runCreative — promo video (fake models)", () => {
  it("builds a 5-slide motion slideshow from the brief — words, not a video file", async () => {
    const { chat } = slideshowDeps();
    const result = await runCreative(
      { brief: "A short promo for Ada's Kitchen in Lekki — jollof rice ₦2,500, small chops, catering. WhatsApp 0803 123 4567.", jobType: "promo-video" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.slides).toHaveLength(5);
    expect(result.slides[0].title).toContain("Ada's Kitchen");
    expect(result.slides.map((s) => s.text).join(" ")).toContain("₦2,500");
    expect(result.slides.map((s) => s.text).join(" ")).toContain("price not listed");
    expect(result.html).toBe("");
    expect(result.steps.map((s) => s.agent)).toEqual(["Producer", "Producer", "Analyst", "Auditor", "Messenger"]);
  });

  it("a different brief produces different slides", async () => {
    const { chat } = fakeChat({
      "You are Producer, reading": JSON.stringify({
        businessName: "Bola's Braids",
        whatItDoes: "Hair braiding in Yaba",
        services: ["Knotless braids"],
        prices: [{ item: "Knotless braids", price: "₦15,000", listed: true }],
        contact: "Call 0805 987 6543",
        colours: "",
        notes: "",
      }),
      "You are Producer, putting together": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return JSON.stringify({
          slides: [
            { title: `Braids by ${name}`, text: "Hair braiding in Yaba." },
            { title: "What we do", text: "Knotless braids." },
            { title: "Our work", text: "Knotless braids, neat and long-lasting." },
            { title: "Prices", text: "Knotless braids ₦15,000." },
            { title: "Book now", text: "Call 0805 987 6543." },
          ],
        });
      },
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nOnly facts from the brief.",
    });
    const result = await runCreative(
      { brief: "A short promo for Bola's Braids in Yaba — knotless braids ₦15,000. Call 0805 987 6543.", jobType: "promo-video" },
      { chat },
    );
    expect(result.status).toBe("delivered");
    expect(result.slides[0].title).toContain("Bola's Braids");
    expect(result.slides.map((s) => s.text).join(" ")).not.toContain("Ada's Kitchen");
  });
});

describe("build prompts — the no-invention rule", () => {
  it("the website, flyer and slideshow prompts all forbid extra rows, offers and items", async () => {
    const website = websiteDeps();
    await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat: website.chat },
    );
    const websiteBuild = website.calls.find((c) => c.prompt.includes("You are Designer, building"))?.prompt ?? "";
    expect(websiteBuild).toContain("never add an extra");

    const flyer = flyerDeps();
    await runCreative(
      { brief: "A flyer for Ada's Kitchen — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "flyers" },
      { chat: flyer.chat },
    );
    const flyerBuild = flyer.calls.find((c) => c.prompt.includes("You are Designer, making"))?.prompt ?? "";
    expect(flyerBuild).toContain("never add an extra");
    expect(flyerBuild).toContain("list exactly the items in the facts");

    const slideshow = slideshowDeps();
    await runCreative(
      { brief: "A short promo for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "promo-video" },
      { chat: slideshow.chat },
    );
    const slideshowBuild = slideshow.calls.find((c) => c.prompt.includes("You are Producer, putting together"))?.prompt ?? "";
    expect(slideshowBuild).toContain("never add an extra");
  });
});

describe("build prompts — brief colours and exact wording", () => {
  it("a flyer brief that names colours gets exact colour rules, and the audit checks them and exact sentences", async () => {
    const facts = JSON.stringify({
      businessName: "Ada's Kitchen",
      whatItDoes: "Home cooking and catering in Lekki, Lagos",
      services: ["Jollof rice", "Small chops"],
      prices: [{ item: "Jollof rice", price: "₦2,500", listed: true }],
      contact: "WhatsApp 0803 123 4567, Lekki Phase 1",
      colours: "burgundy and cream",
      notes: "Include this exact sentence: 'Call or WhatsApp us today for pricing and delivery.'",
    });
    const { chat, calls } = fakeChat({
      "You are Designer, reading": facts,
      "You are Designer, making": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return `<!DOCTYPE html><html><head><style>body{background:#FFF8E7;color:#800020}</style></head><body><h1>${name}</h1><p>Home cooking and catering in Lekki</p><table><tr><td>Jollof rice</td><td>₦2,500</td></tr></table><p>Call or WhatsApp us today for pricing and delivery. WhatsApp 0803 123 4567</p></body></html>`;
      },
      "You are Analyst": "Jollof rice ₦2,500 — in the facts. ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nThe flyer uses burgundy and cream and the exact sentence.",
    });
    await runCreative(
      { brief: "A flyer for Ada's Kitchen in burgundy and cream — jollof rice ₦2,500. Include this exact sentence: 'Call or WhatsApp us today for pricing and delivery.' WhatsApp 0803 123 4567.", jobType: "flyers" },
      { chat },
    );
    const flyerBuild = calls.find((c) => c.prompt.includes("You are Designer, making"))?.prompt ?? "";
    expect(flyerBuild).toContain("The brief asked for these colours: burgundy and cream");
    expect(flyerBuild).toContain("Never use pure white #FFFFFF as the background when the brief names cream");
    expect(flyerBuild).toContain("write it word for word, exactly as written");
    expect(flyerBuild).toContain("Write the contact exactly as it appears in the facts");
    expect(flyerBuild).toContain("use that exact sentence as the contact line");
    const audit = calls.find((c) => c.prompt.includes("You are Auditor"))?.prompt ?? "";
    expect(audit).toContain("Fail only for a clearly different colour: pure white #FFFFFF where the brief asked for cream");
    expect(audit).toContain("accept any reasonable rendering of the named colours");
    expect(audit).toContain("#800000 or #742F3E for burgundy");
    expect(audit).toContain("it must appear word for word");
    expect(audit).toContain("differences in case, hyphenation");
    expect(audit).toContain("the flyer never needs to print hex codes");
    expect(audit).toContain("The contact line is placed in code from the facts' contact wording");
    expect(audit).toContain("Do not invent extra required phrases that are not in the brief");
    expect(audit).toContain("do not count a phrase as missing when it appears inside the present contact line");
  });
});

describe("website prompt — the hero design", () => {
  it("the website build prompt asks for a hero, service cards, hours, and a big call button", async () => {
    const { chat, calls } = websiteDeps();
    await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat },
    );
    const build = calls.find((c) => c.prompt.includes("You are Designer, building"))?.prompt ?? "";
    expect(build).toContain("hero");
    expect(build).toContain(".hero img");
    expect(build).toContain("one card per service");
    expect(build).toContain("big call/order button");
    expect(build).toContain("Hours and place");
    expect(build).toContain("print cleanly");
    expect(build).toContain("720px");
    // The design rules ride with the no-invention rule.
    expect(build).toContain("never add an extra");
    expect(build).toContain("Only the services in the facts");
  });

  it("a build that comes back with commentary after </html> delivers a clean page", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, building": () =>
        `<!DOCTYPE html><html><head><style>body{background:#FBF9F4}</style></head><body><header class="hero"><h1>Ada's Kitchen</h1>${HERO_IMAGE_MARKER}<p>Home cooking in Lekki</p></header></body></html>\n\nIn this corrected version:\n- The picture is now in the hero.`,
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nFine.",
    });
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain("Ada's Kitchen");
    expect(result.html).toContain(`<img src="${FAKE_IMG}"`);
    expect(result.html).not.toContain("In this corrected version");
  });
});

describe("runCreativeStage (chunked, one stage per call)", () => {
  it("runs read → build → check → audit, one stage per call, and delivers", async () => {
    const { chat } = websiteDeps();
    let p = emptyCreativeProgress(
      "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.",
      "website",
    );
    expect(p.stage).toBe(1);
    const stages: number[] = [];
    while (p.status === "in-progress" && p.stage !== 0) {
      stages.push(p.stage);
      // Progress survives a JSON round-trip (this is how it is stored
      // between stages on the server).
      p = JSON.parse(JSON.stringify(p)) as CreativeProgress;
      p = await runCreativeStage(p, { chat });
    }
    expect(stages).toEqual([1, 2, 3, 4]);
    expect(p.status).toBe("delivered");
    expect(p.stage).toBe(0);
    expect(p.html).toContain("Ada's Kitchen");
    expect(p.totalCostUsd).toBeLessThan(CREATIVE_MODEL_BUDGET_USD);
  });

  it("a revision restarts at the build stage, reusing the facts", async () => {
    const { chat } = websiteDeps();
    let p = emptyCreativeProgress("A one-page website for Ada's Kitchen.", "website");
    while (p.status === "in-progress" && p.stage !== 0) {
      p = await runCreativeStage(p, { chat });
    }
    expect(p.status).toBe("delivered");
    const revised = creativeRevisionProgress(p, "Make the headline bigger");
    expect(revised.stage).toBe(2);
    expect(revised.facts?.businessName).toBe("Ada's Kitchen");
    expect(revised.html).toBe(p.html);
    // The revision rebuilds from the same facts, without a new read.
    const built = await runCreativeStage(revised, { chat });
    expect(built.stage).toBe(3);
    expect(built.steps.some((s) => s.what.includes("Read the brief again"))).toBe(false);
  });
});

describe("sanitizeHtml", () => {
  it("strips scripts, frames, pictures, forms and event handlers, and keeps the page", () => {
    const dirty = `<!DOCTYPE html><html><head><style>h1{color:#13271C}</style><script>alert(1)</script></head><body onload="steal()"><h1>Ada's Kitchen</h1><img src="https://evil.example/x.png" onerror="steal()"><iframe src="https://evil.example"></iframe><a href="javascript:steal()">click</a><a href="https://wa.me/2348031234567">WhatsApp</a><form action="https://evil.example"><input></form></body></html>`;
    const clean = sanitizeHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("<img");
    expect(clean).not.toContain("<form");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("Ada's Kitchen");
    expect(clean).toContain("https://wa.me/2348031234567");
    expect(clean).toContain("<style>h1{color:#13271C}</style>");
  });

  it("keeps a picture only when it is our own embedded data URI", () => {
    const ours = `<h1>Ada's Kitchen</h1><img src="data:image/jpeg;base64,/9j/FAKEBASE64==" alt="Ada's Kitchen">`;
    const clean = sanitizeHtml(ours);
    expect(clean).toContain('<img src="data:image/jpeg;base64,/9j/FAKEBASE64=="');
    expect(clean).toContain("Ada's Kitchen");
  });

  it("strips an external picture, a javascript: picture, and a handler on our own picture", () => {
    const external = `<img src="https://evil.example/x.png">`;
    expect(sanitizeHtml(external)).not.toContain("<img");
    const js = `<img src="javascript:steal()">`;
    expect(sanitizeHtml(js)).not.toContain("<img");
    const handler = `<img src="data:image/jpeg;base64,/9j/FAKE==" onerror="steal()" alt="x">`;
    const clean = sanitizeHtml(handler);
    expect(clean).toContain('<img src="data:image/jpeg;base64,/9j/FAKE=="');
    expect(clean).not.toContain("onerror");
  });

  it("removes a <title> with its text — the text would print twice", () => {
    const dirty = `<!DOCTYPE html><html><head><title>Ada's Kitchen</title><style>h1{color:#13271C}</style></head><body><h1>Ada's Kitchen</h1><p>Food.</p></body></html>`;
    const clean = sanitizeHtml(dirty);
    expect(clean).not.toContain("<title");
    // The name appears once — the headline — not twice.
    expect(clean.match(/Ada's Kitchen/g)?.length).toBe(1);
    expect(clean).toContain("<h1>Ada's Kitchen</h1>");
  });
});

describe("extractHtmlDocument", () => {
  const page = `<!DOCTYPE html><html><head><style>h1{color:#13271C}</style></head><body><h1>Ada's Kitchen</h1><p>Food.</p></body></html>`;

  it("drops words before the page and commentary after it", () => {
    const reply = `Here is your website:\n\n\`\`\`html\n${page}\n\`\`\`\n\nIn this corrected version:\n- The picture is now in the hero.`;
    const out = extractHtmlDocument(reply);
    expect(out).toBe(page);
    expect(out).not.toContain("Here is your website");
    expect(out).not.toContain("In this corrected version");
  });

  it("leaves a clean page untouched", () => {
    expect(extractHtmlDocument(page)).toBe(page);
  });

  it("returns the text as-is when there is no complete document", () => {
    const fragment = `<h1>Ada's Kitchen</h1><p>Food.</p>`;
    expect(extractHtmlDocument(fragment)).toBe(fragment);
    const unclosed = `<!DOCTYPE html><html><body><h1>Ada's Kitchen</h1>`;
    expect(extractHtmlDocument(unclosed)).toBe(unclosed);
  });
});

describe("pruneUnknownPriceRows", () => {
  const facts: CreativeFacts = {
    businessName: "Ada's Kitchen",
    whatItDoes: "Home cooking in Lagos",
    services: ["Jollof rice", "Fried rice", "Chicken", "Small chops"],
    prices: [
      { item: "Jollof rice", price: "₦2,500", listed: true },
      { item: "Fried rice", price: "₦2,500", listed: true },
      { item: "Chicken", price: "₦2,000", listed: true },
      { item: "Small chops", price: "₦1,500", listed: true },
    ],
    contact: "Call 0803 123 4567",
    colours: "",
    notes: "",
  };

  it("drops an invented row and keeps exactly the brief's items", () => {
    const html = `<h1>Ada's Kitchen</h1><table><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody><tr><td>Jollof rice</td><td>₦2,500</td></tr><tr><td>Combo deal</td><td>₦5,000</td></tr><tr><td>Chicken</td><td>₦2,000</td></tr></tbody><tfoot><tr><td>Special Offers</td><td>price not listed</td></tr></tfoot></table>`;
    const out = pruneUnknownPriceRows(html, facts);
    expect(out).toContain("Jollof rice");
    expect(out).toContain("Chicken");
    expect(out).not.toContain("Combo deal");
    expect(out).not.toContain("Special Offers");
  });

  it("keeps a facts item with no price — its row still says 'price not listed'", () => {
    const noPriceFacts: CreativeFacts = {
      ...facts,
      prices: [{ item: "Small chops", price: "price not listed", listed: false }],
    };
    const html = `<table><tbody><tr><td>Small chops</td><td>price not listed</td></tr><tr><td>Special Offers</td><td>price not listed</td></tr></tbody></table>`;
    const out = pruneUnknownPriceRows(html, noPriceFacts);
    expect(out).toContain("Small chops");
    expect(out).toContain("price not listed");
    expect(out).not.toContain("Special Offers");
  });

  it("matches case-insensitively with extra whitespace, and keeps header and note rows", () => {
    const html = `<table><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody><tr><td>  JOLLOF RICE </td><td>₦2,500</td></tr><tr><td colspan="2">All prices include tax</td></tr></tbody></table>`;
    const out = pruneUnknownPriceRows(html, facts);
    expect(out).toContain("JOLLOF RICE");
    expect(out).toContain("Item");
    expect(out).toContain("All prices include tax");
  });

  it("leaves the page untouched when the brief lists no prices", () => {
    const html = `<table><tbody><tr><td>Special Offers</td><td>price not listed</td></tr></tbody></table>`;
    expect(pruneUnknownPriceRows(html, { ...facts, prices: [] })).toBe(html);
  });
});

describe("buildImagePrompt", () => {
  it("uses only the brief's facts, and says no text in the picture", () => {
    const facts: CreativeFacts = {
      businessName: "Ada's Kitchen",
      whatItDoes: "Home cooking and catering in Lekki, Lagos",
      services: ["Jollof rice", "Small chops"],
      prices: [{ item: "Jollof rice", price: "₦2,500", listed: true }],
      contact: "WhatsApp 0803 123 4567",
      colours: "",
      notes: "",
    };
    const prompt = buildImagePrompt(facts, "flyers");
    expect(prompt).toContain("Ada's Kitchen");
    expect(prompt).toContain("Jollof rice");
    expect(prompt).toMatch(/no text/i);
    expect(prompt).toMatch(/no words/i);
    // The picture prompt carries no price — a price in the picture
    // would be a lie the customer paid for.
    expect(prompt).not.toContain("₦2,500");
    expect(prompt).not.toContain("0803");
  });
});

describe("insertHeroImage", () => {
  const img = "data:image/jpeg;base64,/9j/FAKE==";
  it("replaces the marker when the model left one", () => {
    const html = `<h1>Ada's Kitchen</h1>${HERO_IMAGE_MARKER}<p>Food.</p>`;
    const out = insertHeroImage(html, img, "Ada's Kitchen");
    expect(out).not.toContain(HERO_IMAGE_MARKER);
    expect(out).toContain(`<img src="${img}"`);
    expect(out.indexOf("</h1>")).toBeLessThan(out.indexOf("<img"));
  });
  it("falls back to right after the headline when there is no marker", () => {
    const html = `<h1>Ada's Kitchen</h1><p>Food.</p>`;
    const out = insertHeroImage(html, img, "Ada's Kitchen");
    expect(out).toContain(`</h1><img src="${img}"`);
  });
  it("leaves the picture out when there is no headline to hang it on", () => {
    const out = insertHeroImage(`<p>Food.</p>`, img, "Ada's Kitchen");
    expect(out).not.toContain("<img");
  });
});

const FAKE_IMG = "data:image/jpeg;base64,/9j/FAKEBASE64==";

function fakeImage(costUsd = 0.009) {
  let calls = 0;
  const image = async (input: { prompt: string }): Promise<ImageResult | null> => {
    calls += 1;
    return { dataUri: FAKE_IMG, costUsd, model: "gpt-image-1.5" };
  };
  return { image, calls: () => calls };
}

describe("runCreative — the picture", () => {
  it("makes one picture for a website, puts it in the page, and records its cost", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, building": (prompt) => {
        const name = businessNameFromPrompt(prompt);
        return `<!DOCTYPE html><html><head><style>body{background:#FBF9F4}</style></head><body><h1>${name}</h1>${HERO_IMAGE_MARKER}<p>Home cooking in Lekki</p></body></html>`;
      },
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nThe website only uses facts from the brief.",
    });
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.image).toBe(FAKE_IMG);
    expect(result.html).toContain(`<img src="${FAKE_IMG}"`);
    expect(result.html).not.toContain(HERO_IMAGE_MARKER);
    // The picture's cost sits in the money log like any other cost.
    expect(result.steps.some((s) => s.what.includes("Made one picture"))).toBe(true);
    expect(result.steps.find((s) => s.what.includes("Made one picture"))?.costUsd).toBe(0.009);
    expect(result.totalCostUsd).toBeCloseTo(0.013, 6);
    expect(result.totalCostUsd).toBeLessThan(CREATIVE_MODEL_BUDGET_USD);
  });

  it("hangs the picture after the headline when the model left no marker", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, making": () =>
        `<!DOCTYPE html><html><body><h1>Ada's Kitchen</h1><table><tr><td>Jollof rice</td><td>₦2,500</td></tr></table></body></html>`,
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nFine.",
    });
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A flyer for Ada's Kitchen — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "flyers" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain(`</h1><img src="${FAKE_IMG}"`);
  });

  it("puts the picture on the first slide of a slideshow", async () => {
    const { chat } = slideshowDeps();
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A short promo for Ada's Kitchen in Lekki — jollof rice ₦2,500, small chops, catering. WhatsApp 0803 123 4567.", jobType: "promo-video" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.image).toBe(FAKE_IMG);
    expect(result.slides).toHaveLength(5);
    expect(result.slides[0].image).toBe(FAKE_IMG);
    expect(result.slides.slice(1).every((s) => s.image === undefined)).toBe(true);
  });

  it("still delivers without a picture when the picture service does not answer, and says so", async () => {
    const { chat } = websiteDeps();
    const image = async (): Promise<ImageResult | null> => {
      throw new Error("OpenAI images 500: boom");
    };
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.image).toBeNull();
    expect(result.html).not.toContain("<img");
    expect(result.html).toContain("Ada's Kitchen");
    expect(result.steps.some((s) => s.what.includes("No picture this time"))).toBe(true);
  });

  it("makes the picture once — a revision reuses it", async () => {
    let auditorCalls = 0;
    const { chat } = websiteDeps();
    const countingChat = async (input: Parameters<typeof chat>[0]) => {
      if (input.messages[0].content.includes("You are Auditor")) {
        auditorCalls += 1;
        if (auditorCalls === 1) {
          return { model: input.model, text: "FIX\nThe website needs the address shown near the contact.", usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, costUsd: 0.001 };
        }
        return { model: input.model, text: "PASS\nFixed.", usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, costUsd: 0.001 };
      }
      return chat(input);
    };
    const { image, calls } = fakeImage();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat: countingChat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.revisions).toBe(1);
    expect(calls()).toBe(1);
    expect(result.html).toContain(`<img src="${FAKE_IMG}"`);
  });

  it("never sends the picture's bytes to the Auditor — only a placeholder", async () => {
    const { chat, calls } = websiteDeps();
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    const auditorPrompt = calls.find((c) => c.prompt.includes("You are Auditor"))?.prompt ?? "";
    expect(auditorPrompt).not.toContain("FAKEBASE64");
    expect(auditorPrompt).toContain("[picture]");
    // The Auditor is told the marker means a picture IS there, so it
    // never flags the placeholder as a missing image.
    expect(auditorPrompt).toContain("it is not a missing image");
  });

  it("the picture lands inside the hero, ahead of the headline, when the marker is first", async () => {
    const { chat } = fakeChat({
      "You are Designer, reading": ADA_FACTS,
      "You are Designer, building": () =>
        `<!DOCTYPE html><html><head><style>.hero img{width:100%;border-radius:16px}</style></head><body><header class="hero">${HERO_IMAGE_MARKER}<h1>Ada's Kitchen</h1><p>Home cooking in Lekki</p></header><section><h2>What we serve</h2><p>Jollof rice — ₦2,500</p></section></body></html>`,
      "You are Analyst": "ALL FACTS CHECK OUT",
      "You are Auditor": "PASS\nFine.",
    });
    const { image } = fakeImage();
    const result = await runCreative(
      { brief: "A one-page website for Ada's Kitchen in Lekki — jollof rice ₦2,500. WhatsApp 0803 123 4567.", jobType: "website" },
      { chat, image },
    );
    expect(result.status).toBe("delivered");
    expect(result.html).toContain(`<header class="hero"><img src="${FAKE_IMG}"`);
    expect(result.html.indexOf("<img")).toBeLessThan(result.html.indexOf("<h1>"));
    expect(result.html).not.toContain(HERO_IMAGE_MARKER);
  });
});

describe("enforceFlyerFacts", () => {
  const facts: CreativeFacts = {
    businessName: "Fuel Solutions",
    whatItDoes: "Fuel delivery",
    services: ["Petrol", "Diesel"],
    prices: [
      { item: "Petrol", price: "₦1,000", listed: true },
      { item: "Diesel", price: "₦1,200", listed: true },
    ],
    contact: "Call or WhatsApp us today for pricing and delivery. 08162221720",
    colours: "burgundy #800000 and cream #F5F5DC",
    notes: "",
  };
  it("forces the brief's hex codes over the model's wrong colours", () => {
    const html = `<!DOCTYPE html><html><head><style>body{background:#FFFFFF;color:#FF0000}h1{color:#FF0000}</style></head><body><h1>Fuel Solutions</h1><p>Call or WhatsApp us today for pricing and delivery. 08162221720</p></body></html>`;
    const out = enforceFlyerFacts(html, facts);
    expect(out).toContain("body{background:#F5F5DC !important}");
    expect(out).toContain("h1,h2,h3{color:#800000 !important}");
  });
  it("replaces a reworded contact line with the exact contact from the facts", () => {
    const html = `<!DOCTYPE html><html><head></head><body><h1>Fuel Solutions</h1><p>Located at your convenience. Contact us: 08162221720</p></body></html>`;
    const out = enforceFlyerFacts(html, facts);
    expect(out).toContain("Call or WhatsApp us today for pricing and delivery. 08162221720");
    expect(out).not.toContain("Located at your convenience");
    expect(out).not.toContain("Contact us: 08162221720");
  });
  it("replaces the 'Contact us | Call or WhatsApp' rewording too", () => {
    const html = `<!DOCTYPE html><html><head></head><body><h1>Fuel Solutions</h1><p>Contact us: 08162221720 | Call or WhatsApp for pricing and delivery.</p></body></html>`;
    const out = enforceFlyerFacts(html, facts);
    expect(out).toContain("Call or WhatsApp us today for pricing and delivery. 08162221720");
    expect(out).not.toContain("Contact us: 08162221720");
  });
  it("appends the contact when the flyer has none at all", () => {
    const html = `<!DOCTYPE html><html><head></head><body><h1>Fuel Solutions</h1><p>Fuel delivery</p></body></html>`;
    const out = enforceFlyerFacts(html, facts);
    expect(out).toContain("<p>Call or WhatsApp us today for pricing and delivery. 08162221720</p>");
  });
  it("leaves a flyer alone when the colours and contact are already right", () => {
    const html = `<!DOCTYPE html><html><head><style>body{background:#F5F5DC}h1{color:#800000}</style></head><body><h1>Fuel Solutions</h1><p>Call or WhatsApp us today for pricing and delivery. 08162221720</p></body></html>`;
    const out = enforceFlyerFacts(html, facts);
    expect(out).toContain("Call or WhatsApp us today for pricing and delivery. 08162221720");
    expect(out).not.toContain("Located at your convenience");
  });
  it("does not inject a colour override when the brief names no hex codes", () => {
    const noHex: CreativeFacts = { ...facts, colours: "burgundy and cream" };
    const html = `<!DOCTYPE html><html><head></head><body><h1>Fuel Solutions</h1><p>Call or WhatsApp us today for pricing and delivery. 08162221720</p></body></html>`;
    expect(enforceFlyerFacts(html, noHex)).not.toContain("!important");
  });
});
