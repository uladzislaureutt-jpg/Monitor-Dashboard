import assert from "node:assert/strict";
import { test } from "node:test";
import { groupStoryRelatedByNewsroom, distinctStoryNewsrooms, storyNewsroomKey } from "../src/storySourceGroups.ts";

const item = (id, source, title, url = `https://publisher.test/article/${id}`) => ({
  id, documentUid: `article:${id}`, source, title, url,
});

test("Oman story: four Anadolu titles collapse to one newsroom row with three accessible articles", () => {
  const articles = [
    item(1, "Zerkalo.io", "Лукашенко встретился с султаном Омана"),
    item(2, "24 канал", "Лукашенко взял сына на переговоры"),
    item(3, "Anadolu Ajansı", "Беларусь и Оман намерены углубить экономические связи"),
    item(4, "Anadolu Ajansı", "Президент Беларуси и султан хотят углубить торговые связи"),
    item(5, "Anadolu Ajansı", "Лидеры стремятся укрепить экономические связи"),
    item(6, "Anadolu Ajansı", "Обсудили совместные экономические проекты"),
    item(7, "Times of Oman", "Султан принял президента Беларуси"),
  ];
  const groups = groupStoryRelatedByNewsroom(articles, 1);
  assert.equal(groups.length, 3);
  const agency = groups.find(group => group.source === "Anadolu Ajansı");
  assert.equal(agency?.lead.id, 3);
  assert.deepEqual(agency?.additional.map(a => a.id), [4,5,6]);
  assert.equal(distinctStoryNewsrooms(articles), 4);
});
test("source normalization handles alternative case and Turkish diacritics", () => {
  assert.equal(storyNewsroomKey("Anadolu Ajansı"), storyNewsroomKey("ANADOLU AJANSI"));
  const groups = groupStoryRelatedByNewsroom([
    item(1, "Zerkalo.io", "Primary"),
    item(2, "Anadolu Ajansı", "One"),
    item(3, "ANADOLU AJANSI", "Two"),
  ], 1);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].additional.length, 1);
});
test("identical URL and repeated database item do not generate another headline", () => {
  const articles = [
    item(1,"Zerkalo.io","Primary"),
    item(2,"Anadolu Ajansı","First","https://www.aa.com.tr/story/23?utm_source=api"),
    item(2,"Anadolu Ajansı","First","https://www.aa.com.tr/story/23?utm_source=api"),
    item(3,"Anadolu Ajansı","Repeat","https://aa.com.tr/story/23?utm_source=feed"),
    item(4,"Anadolu Ajansı","Distinct update","https://aa.com.tr/story/24"),
  ];
  const groups = groupStoryRelatedByNewsroom(articles,1);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].additional.map(item=>item.id), [4]);
});
test("different angles or update URLs are preserved; newsroom count is not article count", () => {
  const wire = [item(2,"Anadolu Ajansı","Trade"),item(3,"Anadolu Ajansı","Investment"),item(4,"Anadolu Ajansı","Visit")];
  const multi = [item(5,"Reuters","Trade"),item(6,"AP","Investment")];
  assert.equal(distinctStoryNewsrooms(wire),1);
  assert.equal(distinctStoryNewsrooms(multi),2);
  assert.equal(groupStoryRelatedByNewsroom(wire,999)[0].additional.length,2);
});
