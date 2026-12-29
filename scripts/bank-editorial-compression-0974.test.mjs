import test from "node:test";
import assert from "node:assert/strict";
import { exactCompressForProfile, compressionReduction } from "../src/editorialCompression.ts";

const source = [
  "Банковский сектор постепенно адаптируется к новым экономическим условиям. Участники рынка обсуждают текущую ситуацию и возможные сценарии дальнейшего развития. Многие кредитные организации пересматривают собственные планы и подходы к управлению ликвидностью.",
  "Ключевая ставка составляет 9,5 процента годовых и влияет на стоимость кредитов. «Мы сохраняем осторожный подход к оценке рисков», — заявил представитель регулятора. Александр Иванов отметил важность устойчивости банковской системы. Эксперты продолжают внимательно наблюдать за изменением рыночных условий.",
  "Объём требований к капиталу остаётся значительным для участников финансового рынка. Банки уделяют внимание качеству активов и формированию резервов. Дополнительные материалы публикуются на официальном сайте организации по итогам каждого квартала.",
].join("\n\n");

test("Bank Exact works locally, is extractive and preserves paragraphs", () => {
  const result = exactCompressForProfile(source, "standard", "sep", true);
  assert.ok(result.reductionPct > 0, "should actually shorten removable prose");
  assert.ok(result.text.includes("\n\n"), "paragraph boundary must survive");
  assert.ok(result.text.includes("9,5 процента"), "numeric fact survives");
  assert.ok(result.text.includes("«Мы сохраняем осторожный подход к оценке рисков»"), "direct quote survives verbatim");
  assert.ok(result.text.includes("Александр Иванов"), "proper name survives");
  const normalizedSource = source.replace(/\s+/g, " ").trim();
  for (const sentence of result.text.split(/\n\n/).flatMap((p) => p.split(/(?<=[.!?…])\s+/))) {
    assert.ok(normalizedSource.includes(sentence.trim()), `rewritten sentence: ${sentence}`);
  }
  assert.equal(compressionReduction(source, result.text), result.reductionPct);
});

test("Bank Exact keeps Belarusian text, does not invent content and reports no safe reduction", () => {
  const by = "Нацыянальны банк захоўвае асцярожны падыход да ацэнкі рызык. Удзельнікі рынка абмяркоўваюць бягучую сітуацыю і магчымыя сцэнарыі развіцця. Крэдытныя арганізацыі пераглядаюць уласныя планы і падыходы да кіравання ліквіднасцю. Стаўка па новых крэдытах складае 12,4 працэнта гадавых.";
  const result = exactCompressForProfile(by, "standard", "sep", true);
  assert.ok(result.reductionPct > 0);
  assert.ok(result.text.includes("12,4 працэнта"), "Belarusian number survives");
  const normalized = by.replace(/\s+/g, " ").trim();
  for (const sentence of result.text.split(/\n\n/).flatMap((p) => p.split(/(?<=[.!?…])\s+/))) assert.ok(normalized.includes(sentence.trim()));
  const tiny = exactCompressForProfile("Короткая новость банка. Второе предложение.", "standard", "sep");
  assert.equal(tiny.reductionPct, 0);
  assert.match(tiny.text, /Короткая новость банка/);
});
