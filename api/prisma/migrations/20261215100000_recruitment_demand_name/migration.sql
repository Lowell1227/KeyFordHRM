ALTER TABLE "recruitment_demands" ADD COLUMN "recruitment_name" VARCHAR(100);
CREATE TABLE "recruitment_demand_names" (
  "demand_id" UUID NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  CONSTRAINT "recruitment_demand_names_pkey" PRIMARY KEY ("demand_id", "name"),
  CONSTRAINT "recruitment_demand_names_demand_id_fkey" FOREIGN KEY ("demand_id") REFERENCES "recruitment_demands"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
