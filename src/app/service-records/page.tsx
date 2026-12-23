import type { Metadata } from "next";
import { ServiceRecordsBoard } from "@/components/service-records/ServiceRecordsBoard";

export const metadata: Metadata = {
  title: "サービス実績",
};

export default function ServiceRecordsPage() {
  return <ServiceRecordsBoard />;
}
