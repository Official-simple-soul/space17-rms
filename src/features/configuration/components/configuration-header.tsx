import { PageHeader } from "@/components/ui/surface";

export function ConfigurationHeader({ action }: { action?: React.ReactNode }) {
  return (
    <PageHeader
      title="Numbering"
      description="How reference numbers look on requests, payments and reports."
      action={action}
    />
  );
}
