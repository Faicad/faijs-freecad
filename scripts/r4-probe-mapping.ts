// R-4 (2026-10-09): 打印一份 FCStd 的转换期 mapping 处置分布 + gaps。
// 用途：判定 product-viability 门禁是「判对了」还是「误杀」——误杀的判据是
// 「该产物本来就有别的 gap（已经不发货）」或「源档里确实没有任何可建模对象」。
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { convertFcstdFile } from '../src/convert.js';

const files = process.argv.slice(2).filter((a) => !a.startsWith('-'));

for (const f of files) {
  const r = await convertFcstdFile(f, { keepGappedContainer: true });
  const zip = (r as unknown as { zip?: Uint8Array }).zip;
  let dispositions: Record<string, number> = {};
  if (zip) {
    // 直接从产物 zip 里找不到 mapping.json（keepGappedContainer 也写），退化为
    // 读取源码盘上的产物：这里用 convert 返回的 counts 代替。
    void readFileSync;
  }
  const counts = r.counts as unknown as Record<string, number>;
  console.log(`== ${basename(f)}`);
  console.log(`   ok=${r.ok} gaps=${JSON.stringify(r.gaps)}`);
  console.log(`   counts=${JSON.stringify(counts)}`);
  void dispositions;
}
