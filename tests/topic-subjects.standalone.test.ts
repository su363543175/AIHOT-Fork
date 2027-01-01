import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTITIES, entityIdentity, entitySubjects } from "@aihot/backend/editorial/vocabulary";
import { TOPICS, matchTopicSlugs, searchTags } from "@aihot/backend/publication/topics";
import { projectTopicTags, type TopicEvidence } from "@aihot/backend/publication/topic-subjects";

const project = (overrides: Partial<TopicEvidence>) => projectTopicTags({
  tags: [], owner: null, factSubject: null, title: null, originalTitle: null, ...overrides,
});

test("every configured institution has a path from fact subject to its own page, independent of the prompt", () => {
  for (const { entityId, slug } of TOPICS) {
    if (!entityId) continue;
    const subject = ENTITIES[entityId]!.name;
    assert.equal(entityIdentity(subject), entityId);
    const tags = project({ owner: entityId, factSubject: subject });
    assert.deepEqual(matchTopicSlugs({ title: "新进展", originalTitle: null, tags }), [slug]);
    assert.ok(matchTopicSlugs({ title: subject + " 新进展", originalTitle: null, tags }).includes(slug));
    assert.strictEqual(project({ owner: entityId, factSubject: subject, tags }), tags);
  }
});

test("use actors, respect editorial overrides and do not infer from a comparison, source or roundup", () => {
  assert.deepEqual(project({ title: "财政部会计司印发新准则", factSubject: "财政部会计司" }), ["entity:mof"]);
  assert.deepEqual(project({ title: "财政部干部参加培训", factSubject: "财政部干部" }), []);
  assert.deepEqual(project({ title: "北京国家会计学院与中兴新云合作", factSubject: "北京国家会计学院、中兴新云" }), ["entity:nai", "entity:ztccloud"]);
  assert.deepEqual(project({ factSubject: "某研究团队", title: "中兴新云发布财务共享方案" }), []);
  assert.deepEqual(project({ factSubject: "中兴新云", composite: true }), []);
  assert.deepEqual(project({ factSubject: "中兴新云", manualTags: ["entity:mof"], tags: ["entity:mof"] }), ["entity:mof"]);
  assert.deepEqual(project({ title: "用友与金蝶对比" }), []);
  assert.deepEqual(project({ originalTitle: "Ministry of Finance issues new guidance", factSubject: "财政部" }), ["entity:mof"]);
  for (const title of ["用友和金蝶对比", "某平台接入金蝶", "财政部与中注协召开会议"]) {
    assert.deepEqual(project({ title }), []);
  }
});

test("a foreign fact cannot inherit an entity tag without evidence in the source or headline", () => {
  const row = { title: "某公司完成预算系统升级", tags: ["行业动态", "entity:ztccloud"], factSubject: "某公司" };
  assert.deepEqual(project(row), ["行业动态"]);
  assert.deepEqual(project({ ...row, manualTags: row.tags }), row.tags);
  assert.deepEqual(project({ ...row, title: "某公司集成中兴新云" }), row.tags);
  assert.deepEqual(project({ ...row, title: "中兴新云发布预算系统", factSubject: "中兴新云" }), ["行业动态", "entity:ztccloud"]);
});

test("joint subjects survive projection without pre-existing tags", () => {
  assert.deepEqual(project({ title: "用友与金蝶联合发布财务云", factSubject: "用友与金蝶" }), ["entity:yonyou", "entity:kingdee"]);
  assert.deepEqual(entitySubjects("财政部, 中国注册会计师协会, and 国务院国资委"), ["mof", "cicpa", "sasac"]);
  assert.deepEqual(entitySubjects("财政部, Unknown team, and 国务院国资委"), ["mof", null, "sasac"]);
  const tags = project({ title: "财政部发布新政策", factSubject: "财政部" });
  assert.deepEqual(matchTopicSlugs({ title: "财政部发布新政策", originalTitle: null, tags }), ["mof"]);
  assert.deepEqual(searchTags({ title: "财政部发布新政策", originalTitle: null, tags }), ["entity:mof"]);
});
