// CSV 导出 —— M3 验收第 5 条：**首三字节必须是 EF BB BF**
//
// Excel 靠文件头识别编码，没有 BOM 就按本地 ANSI 读。失败形态极阴险：
// **WPS 打开完全正常、Excel 全乱码** —— 开发者本机装的多半是 WPS，大概率测不出来。
// 所以 07 号文档把这条写成 golden 测试，就是这一个文件。

import test from 'node:test';
import assert from 'node:assert/strict';

import { toCsv, toUtf8Bytes, withBom } from '../export/csv.ts';

test('导出文本的首三字节是 EF BB BF', () => {
  const bytes = toUtf8Bytes(withBom(toCsv([['项目', '金额（W）'], ['现金', 70]])));
  assert.equal(bytes[0], 0xef);
  assert.equal(bytes[1], 0xbb);
  assert.equal(bytes[2], 0xbf);
});

test('BOM 只加一个，不是每行一个', () => {
  const text = withBom(toCsv([['a'], ['b'], ['c']]));
  const bomCount = [...text].filter((ch) => ch === '﻿').length;
  assert.equal(bomCount, 1);
});

test('中文与负号原样保留（UTF-8 编码后可还原）', () => {
  const csv = toCsv([['设备维护费', '−11'], ['应收款贴现', '-3']]);
  const round = new TextDecoder().decode(toUtf8Bytes(withBom(csv)));
  assert.ok(round.includes('设备维护费'));
  assert.ok(round.includes('应收款贴现'));
  assert.ok(round.includes('−11'), 'U+2212 减号必须原样保留');
});

test('RFC 4180 转义：逗号 / 引号 / 换行的字段要加引号，内部引号翻倍', () => {
  assert.equal(toCsv([['a,b']]), '"a,b"');
  assert.equal(toCsv([['他说"好"']]), '"他说""好"""');
  assert.equal(toCsv([['第一行\n第二行']]), '"第一行\n第二行"');
  assert.equal(toCsv([['普通']]), '普通');
});

test('行分隔用 CRLF —— Excel 对它最省心', () => {
  assert.equal(toCsv([['a'], ['b']]), 'a\r\nb');
});

test('数字不加引号，也不被改写成千分位（导出的是数据不是显示）', () => {
  assert.equal(toCsv([[1234, -56]]), '1234,-56');
});
