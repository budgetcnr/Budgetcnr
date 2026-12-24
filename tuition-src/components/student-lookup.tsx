"use client";

import { FormEvent, useState } from "react";
import { ChevronDown, Download, GraduationCap, WalletCards, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {teacherDisplayName} from '@/lib/display-name';
import PasswordInput from "@/components/password-input";
import PaymentLink from "@/components/payment-link";
import { getTuitionDetails } from "@/lib/tuition-details";

type Charge = {
  academicYear: number; semester: number; classRoom: string;
  item: string; due: number | null; paid: number | null; outstanding: number; updatedAt: string;
};
export type LookupResult = {
  student: { studentId: string; fullName: string; classRoom: string; advisor: string; studyProgram?: string; classHistory?: {academicYear:number;semester:number;classRoom:string}[] };
  charges: Charge[]; demo: boolean; chargesAvailable?: boolean; reportOnly?: boolean; asOf?: string; reportedTotal?: number; detailsAvailable?: boolean; listedInReport?: boolean;
};
const money = (value: number) => new Intl.NumberFormat("th-TH", { maximumFractionDigits: 2 }).format(value);

export default function StudentLookup({ onResultChange, initialResult, onBack, embedded=false }: { onResultChange?: (open: boolean) => void; initialResult?: LookupResult; onBack?:()=>void; embedded?:boolean }) {
  const [nationalId, setNationalId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [result, setResult] = useState<LookupResult | null>(initialResult ?? null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const total = result?.reportedTotal ?? result?.charges.reduce((sum, row) => sum + row.outstanding, 0) ?? 0;
  const feeDetails = result && getTuitionDetails(result.student.classRoom, result.student.studyProgram);
  const groups = result ? Array.from(new Set(result.charges.map(row => `${row.semester}/${row.academicYear}`)))
    .map(key => ({ key, rows: result.charges.filter(row => `${row.semester}/${row.academicYear}` === key) }))
    .sort((a, b) => b.rows[0].academicYear - a.rows[0].academicYear || b.rows[0].semester - a.rows[0].semester) : [];

  async function lookup(event: FormEvent) {
    event.preventDefault();
    setLoading(true); setError("");
    try {
      const response = await fetch("/tuition/api/student-check", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ nationalId, studentId }), cache: "no-store",
      });
      const data = await response.json() as LookupResult & { error?: string };
      if (!response.ok) throw new Error(data.error || "ไม่สามารถตรวจสอบข้อมูลได้");
      setResult(data); onResultChange?.(true); setNationalId(""); setStudentId("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "กรุณาลองใหม่ภายหลัง");
    } finally { setLoading(false); }
  }

  return (
    <section aria-label={embedded ? "รายละเอียดค่าบำรุงการศึกษานักเรียน" : undefined} aria-labelledby={embedded ? undefined : "student-title"} className={result ? `student-result min-w-0 ${embedded ? "pb-4" : "pb-36 sm:pb-40"}` : "student-portal min-w-0"}>
      {!result ? (
        <Card className="login-card student-card">
          <CardHeader className="login-card-head">
            <div className="portal-icon student-icon"><GraduationCap className="h-6 w-6" /></div>
            <CardTitle id="student-title" className="portal-title">นักเรียน / ผู้ปกครอง</CardTitle>
          </CardHeader>
          <CardContent className="login-card-content">
            <form onSubmit={lookup} className="login-form">
              <div className="space-y-2"><Label htmlFor="studentId">รหัสนักเรียน</Label>
                <Input id="studentId" inputMode="numeric" autoComplete="username" value={studentId} onChange={e => setStudentId(e.target.value.replace(/\D/g, "").slice(0, 10))} maxLength={10} pattern="[0-9]{4,10}" placeholder="รหัสนักเรียน" className="portal-input" required /></div>
              <div className="space-y-2"><Label htmlFor="nationalId">รหัสผ่าน</Label>
                <PasswordInput id="nationalId" inputMode="numeric" autoComplete="off" value={nationalId} onChange={e => setNationalId(e.target.value.replace(/\D/g, "").slice(0, 13))} maxLength={13} pattern="[0-9]{12,13}" placeholder="รหัสผ่าน" className="portal-input" required /></div>
              {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>}
              <Button disabled={loading} className="portal-button">{loading ? "กำลังตรวจสอบ..." : "เข้าสู่ระบบ"}</Button>
            </form>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-5">
          {!embedded && <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="student-title" className="text-2xl font-bold text-blue-950">ข้อมูลค่าบำรุงการศึกษารายบุคคล</h2>
            <Button variant="outline" onClick={() => { if(onBack) { onBack(); return; } setResult(null); onResultChange?.(false); setError(""); }}>{onBack ? "กลับรายชื่อนักเรียน" : "ออกจากระบบ"}</Button></div>}
          {result.demo && <p className="text-sm text-amber-800">ข้อมูลทดลอง</p>}
          {result.asOf && <p className="text-sm text-slate-600">อ้างอิงรายงานยอดค้าง ณ {new Intl.DateTimeFormat("th-TH", { day:"numeric", month:"long", year:"numeric", timeZone:"Asia/Bangkok" }).format(new Date(`${result.asOf}T00:00:00+07:00`))}</p>}
          <Card className="dashboard-glass"><CardContent className="student-overview p-6"><div className="student-identity space-y-2">
            <h3 className="text-xl font-bold text-blue-950">{result.student.fullName}</h3>
            <p className="text-base text-slate-600">รหัสนักเรียน {result.student.studentId} · ชั้นปัจจุบัน {result.student.classRoom}</p>
            <p className="text-base text-slate-600">กลุ่มวิชา: <span className="font-semibold text-blue-950">{result.student.studyProgram || "ปกติ"}</span></p>
            <p className="text-base text-slate-600">ครูที่ปรึกษา: {teacherDisplayName(result.student.advisor)}</p>
            </div>
            <div className="student-payment-summary"><div className={`student-total rounded-2xl p-5 ${total > 0 || result.chargesAvailable === false ? "bg-blue-950 text-white" : "bg-emerald-50 text-emerald-900"}`}>
              <p className="flex items-center gap-2 text-base"><WalletCards className="h-5 w-5" />ยอดค้างรวมทุกภาคเรียน</p>
              <p className="mt-2 text-3xl font-bold tabular-nums">{result.chargesAvailable === false ? "—" : money(total)} {result.chargesAvailable !== false && <span className="text-lg font-normal">บาท</span>}</p>
              {result.chargesAvailable === false ? <p className="mt-2 text-base">ยังไม่มีข้อมูลค่าบำรุงการศึกษาที่ยืนยันได้</p> : total === 0 && <p className="mt-2 text-base">{result.reportOnly ? "ชำระแล้วตามรายงาน" : result.charges.length ? "ชำระแล้วทุกภาคเรียนที่แสดง" : "ไม่พบรายการเรียกเก็บ"}</p>}
            </div><PaymentLink compact /></div>

          </CardContent></Card>
          <h3 className="text-lg font-semibold text-blue-950">{result.reportOnly ? "ยอดค้างรายภาคเรียน" : "ประวัติรายภาคเรียน"}</h3>
          {groups.map(({ key, rows }) => {
            const year = rows[0].academicYear;
            const buddhistYear = year < 2400 ? year + 543 : year;
            const shortYear = String(buddhistYear).slice(-2);
            const termDetails = buddhistYear === 2569 && rows[0].semester === 2 ? feeDetails : undefined;
            const unavailable = result.chargesAvailable === false;
            const outstanding = rows.reduce((sum,row)=>sum+row.outstanding,0);
            const paid = rows.reduce((sum,row)=>sum+(row.paid ?? 0),0);
            const status = unavailable ? "รอตรวจสอบ" : outstanding === 0 ? "ชำระแล้ว" : paid > 0 ? "ผ่อนชำระ" : "ค้างชำระ";
            return <Card key={key} className="dashboard-glass"><CardContent className="p-5 sm:p-6">
              <details className="term-breakdown">
                <summary>
                  <span className="term-label">
                    {rows[0].classRoom && <span className="class-chip">{historicalClass(result.student.classRoom, year, rows[0].semester, result.student.classHistory).split("/")[0].replace(" (ไม่ยืนยันห้อง)", "")}</span>}
                    ภาคเรียนที่ {rows[0].semester}/{shortYear}
                  </span>
                  <span className={unavailable ? "text-amber-800" : outstanding > 0 ? "text-red-700" : "text-emerald-700"}>
                    <strong>{unavailable ? "—" : money(outstanding) + " บาท"}</strong>
                    <span className="block text-xs">{status}</span>
                  </span>
                </summary>
              <div className="mt-5 space-y-5">{rows.map((row, index) => <div key={index}>
                <p className="font-medium">{row.item.replace(/ยอดค้างค่าเทอม|ยอดค้างค่าบำรุงการศึกษา|ค่าเทอม/g, "ค่าบำรุงการศึกษา")}</p>
                <div className="mt-3 flex items-center justify-end rounded-xl bg-slate-50 px-4 py-3">
                  <p className={`text-lg font-semibold tabular-nums ${row.outstanding>0 ? 'text-red-700' : 'text-emerald-700'}`}>{row.outstanding>0 ? `${money(row.outstanding)} บาท` : 'ชำระแล้ว'}</p>
                </div>
              </div>)}</div>
              {termDetails && (
                <details className="tuition-fee-details mt-4">
                  <summary className="payment-card-button payment-card-details">
                    <span className="fee-details-show">ดูรายละเอียด</span>
                    <span className="fee-details-hide">ซ่อนรายละเอียด</span>
                    <ChevronDown aria-hidden="true" />
                  </summary>
                  <div className="mt-4 rounded-xl bg-slate-50 px-4 py-3">
                    <h5 className="font-semibold text-blue-950">รายการค่าบำรุงการศึกษาตามประกาศโรงเรียน</h5>
                    <dl className="mt-2 divide-y divide-slate-200 text-sm">
                      {termDetails.items.map(([label, amount]) => (
                        <div key={label} className="flex justify-between gap-3 py-2">
                          <dt>{label}</dt>
                          <dd className="shrink-0 text-right tabular-nums">{money(amount)} บาท</dd>
                        </div>
                      ))}
                      <div className="flex justify-between gap-3 py-2 font-semibold text-blue-950">
                        <dt>รวมตามประกาศ</dt>
                        <dd className="shrink-0 text-right tabular-nums">{money(termDetails.items.reduce((sum, [, amount]) => sum + amount, 0))} บาท</dd>
                      </div>
                    </dl>
                    <a
                      className="payment-card-button mt-3"
                      href={`/tuition/notices/2569-2/${termDetails.pdfFilename}`}
                      download={`ประกาศค่าบำรุงการศึกษา-2-2569-${termDetails.pdfFilename}`}
                    >
                      <Download aria-hidden="true" />
                      ดาวน์โหลด PDF
                    </a>
                  </div>
                </details>
              )}
              </details>
            </CardContent></Card>;
          })}
          {groups.length === 0 && <p className="rounded-xl bg-white p-5 text-slate-600">{result.detailsAvailable === false ? result.chargesAvailable === false ? "ยอดรวมและรายละเอียดรายภาคเรียนรอตรวจสอบ" : "รายละเอียดรายภาคเรียนรอตรวจสอบ ใช้ยอดรวมตามรายงาน" : result.chargesAvailable === false ? "รออัปเดตข้อมูลที่ยืนยันได้จากงานการเงิน" : result.reportOnly ? "ชำระครบตามรายงานของห้องนี้" : "ไม่พบรายการเรียกเก็บในระบบ"}</p>}
          {result.reportOnly && <p className="text-sm leading-6 text-slate-500">ภาคเรียนที่ไม่มีรายการค้างในรายงาน หมายถึงชำระครบแล้ว ณ วันที่รายงาน ไม่ใช่ประวัติยอดเงินหรือวันที่ชำระ</p>}
          <p className="text-sm leading-6 text-slate-500">หากยอดไม่ตรงกับหลักฐานการชำระ กรุณาติดต่อเจ้าหน้าที่การเงิน</p>
          {!embedded && <div className="fixed inset-x-0 bottom-0 z-50 border-t border-blue-100 bg-white/95 px-4 pt-4 shadow-[0_-8px_30px_rgba(15,44,86,0.12)] backdrop-blur-lg" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
            <div className="mx-auto flex max-w-3xl items-center justify-between gap-3"><div><p className="text-sm text-slate-600">ยอดค้างรวมทุกภาคเรียน</p>{result.chargesAvailable === false ? <p className="text-sm text-slate-500">ยังไม่มีข้อมูลค่าบำรุงการศึกษาที่ยืนยันได้</p> : total === 0 && <p className="text-sm text-emerald-700">{result.reportOnly ? "ชำระแล้วตามรายงาน" : "ไม่พบยอดค้างในรายการที่แสดง"}</p>}</div>
              <p className={`text-2xl font-bold tabular-nums ${total > 0 || result.chargesAvailable === false ? "text-blue-950" : "text-emerald-700"}`}>{result.chargesAvailable === false ? "—" : money(total)} {result.chargesAvailable !== false && <span className="text-base font-normal">บาท</span>}</p></div>
          </div>}
        </div>
      )}
    </section>
  );
}


export function historicalClass(currentRoom:string, academicYear:number, semester:number, history?:{academicYear:number;semester:number;classRoom:string}[]) {
  const confirmed=history?.find(r=>r.academicYear===academicYear&&r.semester===semester);
  if(confirmed)return confirmed.classRoom;
  const match=/^ม\.(\d+)\/(\d+)$/.exec(currentRoom);
  if(!match)return 'ไม่ระบุห้อง';
  const grade=Number(match[1])-(2569-academicYear);
  return grade>=1&&grade<=6 ? `ม.${grade} (ไม่ยืนยันห้อง)` : 'ไม่ระบุห้อง';
}

