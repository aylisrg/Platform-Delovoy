import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Faq } from "../faq";
import { JsonLd } from "../json-ld";

describe("JsonLd", () => {
  it("не даёт данным из БД закрыть тег script", () => {
    const html = renderToStaticMarkup(<JsonLd graph={[{ name: "</script><script>alert(1)</script>" }]} />);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const json = html.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
    expect(JSON.parse(json)["@graph"][0].name).toBe("</script><script>alert(1)</script>");
  });
});

describe("Faq", () => {
  it("ответы есть в HTML без JavaScript", () => {
    const html = renderToStaticMarkup(<Faq items={[{ question: "Сколько стоит?", answer: "От 800 ₽" }]} />);
    expect(html).toContain("<summary");
    expect(html).toContain("Сколько стоит?");
    expect(html).toContain("От 800 ₽");
  });
});
