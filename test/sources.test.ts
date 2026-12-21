import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalKey, displayHostOf, publicUrl } from "../src/post";
import { configFromEnv } from "../src/config";
import { localToday, formatLocalDay, formatLocalDateTime, isWithinOneDayOfLocalToday } from "../src/time";
import { upsertDigest, setRead, setSaved, listSaved, getDigestByDate } from "../src/db";
import { validateDigest } from "../src/validate";
import { digestSchema } from "../src/schema";
import app from "../src/index";
import example from "../examples/digest.example.json";

describe("public links", () => {
  it.each(["http://site.org", "https://user@site.org", "https://site.org/a b", "https://127.0.0.1",
    "https://[::1]", "https://2130706433", "https://0x7f000001", "https://localhost", "https://host.localhost",
    "https://foo.local","https://abc.internal", "https://example.org.", "https://example.org/"+"a".repeat(2000)])(
    "rejects private or malformed URL %#", url => expect(publicUrl(url)).toBeNull());

  it("keeps meaningful query parameters, case, ordering, duplicate keys and slash", () => {
    const key = canonicalKey("HTTPS://YouTube.com/Watch/?t=42&v=Z&v=A&utm_term=x&fbclid=1&gclid=2&mc_cid=a&mc_eid=b&igshid=c#x");
    expect(key).toBe("url:https://youtube.com/Watch/?t=42&v=Z&v=A");
    expect(canonicalKey(key!)).toBe(key);
    expect(canonicalKey("https://www.twitter.com/user/status/75/video/2/?s=3")).toBe("75");
    expect(canonicalKey("https://x.com/user/status/75/photo/1")).toBe("75");
    expect(canonicalKey("75")).toBe("75");
    expect(displayHostOf("https://bücher.example")).toBe("xn--bcher-kva.example");
  });

  it("enforces mixed-source constraints in both validators", () => {
    const item = {...example.items[0], topic:"city-planning",author:"A. Reader"};
    const valid = {...example,items:[item]};
    const invalid = [
      {...valid,items:[item,{...item,url:item.url+"?utm_campaign=spring"}]},
      {...valid,items:[{...item,author:"a\nb"}]},
      {...valid,items:[{...item,author:"a".repeat(101)}]},
      {...valid,items:[{...item,topic:"wrong--slug"}]},
      {...valid,items:[{...item,url:"https://x.com/alice/status/75/photo/2"}]},
    ];
    expect(validateDigest(valid).success).toBe(true);
    expect(digestSchema.safeParse(valid).success).toBe(true);
    for (const body of invalid) {
      expect(validateDigest(body).success).toBe(false);
      expect(digestSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("reader storage", () => {
  beforeEach(async () => {
    await env.DB.batch(["items","digests","post_state"].map(table => env.DB.prepare("DELETE FROM " + table)));
  });

  it("keeps legacy X state separate from a non-X /status/75 and saves tracking variants once", async () => {
    const date = example.date;
    const x = {...example.items[0],url:"https://x.com/demo/status/75",author:"demo"};
    const article = {...x,url:"https://example.org/a/status/75"};
    await upsertDigest(env.DB,{date,items:[x,article]});
    await env.DB.prepare("UPDATE items SET input_key=NULL WHERE url=?").bind(x.url).run();
    await setRead(env.DB,x.url,true);
    await setSaved(env.DB,article.url+"?utm_source=test",true);
    expect((await getDigestByDate(env.DB,date))!.items.map(item=>[item.read,item.saved])).toEqual([[true,false],[false,true]]);
    await upsertDigest(env.DB,{date,items:[x]});
    expect((await listSaved(env.DB))[0]?.url).toBe(article.url);
    expect((await setSaved(env.DB,article.url + "#x",false)).ok).toBe(true);
    expect(await listSaved(env.DB)).toEqual([]);
  });

  it("drops disallowed images at ingest and checks current hosts on SSR, preconnect and 304", async () => {
    const cfg = {DB:env.DB,INGEST_TOKEN:"test",DEV_BYPASS_AUTH:"1",IMAGE_HOSTS:""};
    const log = vi.spyOn(console,"log");
    const image = "https://cdn.example.org/art.jpg?private=123";
    const digest = {...example,items:[{...example.items[0],media_thumbnail_url:image}]};
    const ingest = () => app.request("http://localhost/api/digests", {
      method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify(digest),
    },cfg);
    const get = (etag = "") => app.request("http://localhost", {headers:{cookie:"thumbs=1","if-none-match":etag}},cfg);
    expect((await ingest()).status).toBe(201);
    expect(log).toHaveBeenCalledWith({event:"ingest_image_dropped",host:"cdn.example.org"});
    expect(JSON.stringify(log.mock.calls)).not.toContain("private=123");
    log.mockRestore();
    expect((await getDigestByDate(env.DB,digest.date))!.items[0]!.thumbnailUrl).toBeNull();
    cfg.IMAGE_HOSTS="cdn.example.org";
    expect((await ingest()).status).toBe(200);
    const html = await (await get()).text();
    expect(html).toContain('rel="preconnect" href="https://cdn.example.org"');
    expect(html).toContain('data-thumb="' + image);
    expect(html).not.toMatch(/<img[^>]*srcset=/);
    cfg.IMAGE_HOSTS="";
    const empty = await get();
    expect(await empty.text()).not.toContain("cdn.example.org");
    cfg.IMAGE_HOSTS="images.example.org";
    const cached = await get(empty.headers.get("etag")!);
    expect(cached.status).toBe(304);
    expect(cached.headers.get("content-security-policy")).toContain("img-src 'self' data: https://images.example.org;");
  });
});

describe("deployment settings", () => {
  it("compares calendar days across both DST changes", () => {
    const zone = "America/New_York";
    expect(localToday(zone,new Date("2026-03-08T04:59:59Z"))).toBe("2026-03-07");
    expect(localToday(zone,new Date("2026-03-09T04:00:00Z"))).toBe("2026-03-09");
    expect(isWithinOneDayOfLocalToday("2026-11-01",zone,new Date("2026-11-02T05:00:00Z"))).toBe(true);
    expect(formatLocalDay("2026-03-08")).toBe("Sunday, March 8, 2026");
    expect(formatLocalDateTime("2026-03-08T07:00:00Z",zone)).toContain("3:00");
  });
  it("defaults to UTC and rejects invalid timezone and CSP hosts", () => {
    expect(configFromEnv({}).timeZone).toBe("UTC");
    expect(()=>configFromEnv({TIME_ZONE:"Mars/Noon"})).toThrow("TIME_ZONE");
    for (const host of ["*.example.org","example.org:8080","https://site.org","a@site.org","evil.test;script-src"]) {
      expect(()=>configFromEnv({IMAGE_HOSTS:host})).toThrow();
    }
  });
});

it.each(["", "   "])("accepts empty deployment settings %#", async blank => {
  const settings = {TIME_ZONE:blank, INGEST_ACCESS:blank, IMAGE_HOSTS:" , CDN.example.org, images.example.org,  "};
  const config = configFromEnv(settings);
  expect(config.timeZone).toBe("UTC");
  expect(config.ingestAccess).toBe("service-token");
  expect([...config.imageHosts]).toEqual(["cdn.example.org", "images.example.org"]);
  const res = await app.request("https://reader.example/api/health", {}, {DB:env.DB, ...settings});
  expect(res.status).toBe(200);
});
