/**
 * Guard (อ่านซอร์สเป็นข้อความ): คอมโพเนนต์ tier ของ ExpenseTable ต้องรับ draftSnapshotRef เป็น ref เอง
 * (ไม่ใช่ .current ที่คัดลอก) และต้องไม่มี memo/hook เพื่อให้ isDraftRow อ่านค่าล่าสุดทุก render
 */

import fs from 'fs';
import path from 'path';

const COMPONENTS_DIR = path.join(__dirname, '../../src/frontend/components');
const read = (file: string) => fs.readFileSync(path.join(COMPONENTS_DIR, file), 'utf8').replace(/\r\n/g, '\n');

const parentSource = read('ExpenseTable.tsx');

describe.each(['ExpenseDesktopTable', 'ExpenseMobileList'])('%s source guard', name => {
  const componentSource = read(`${name}.tsx`);
  const callSites = parentSource.match(new RegExp(`<${name}\\b[\\s\\S]*?/>`, 'g')) ?? [];

  it('is rendered exactly once in ExpenseTable.tsx', () => {
    expect(callSites).toHaveLength(1);
  });

  it('passes draftSnapshotRef as the ref itself', () => {
    expect(callSites[0]).toContain('draftSnapshotRef={draftSnapshotRef}');
  });

  it('does not read .current at the call site (would freeze a stale snapshot)', () => {
    expect(callSites[0]).not.toContain('.current');
  });

  it('is not wrapped in memo()', () => {
    expect(componentSource).not.toMatch(/\bmemo\s*[(<]/);
  });

  it('calls no React hook', () => {
    expect(componentSource).not.toMatch(/\buse[A-Z]\w*\s*[(<]/);
  });

  it('still reads draftSnapshotRef.current at render', () => {
    expect(componentSource).toContain('draftSnapshotRef.current');
  });
});
