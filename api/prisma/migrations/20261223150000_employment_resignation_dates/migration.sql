ALTER TABLE "employment_records"
ADD COLUMN "last_working_date" DATE;

ALTER TABLE "employment_records"
ADD CONSTRAINT "employment_records_resignation_dates_chk"
CHECK (
    "last_working_date" IS NULL
    OR (
        "change_type" = 'resignation'
        AND "employee_status" = 'resigned'
        AND "leave_date" IS NOT NULL
        AND "last_working_date" <= "leave_date"
        AND "effective_from" = "leave_date" + 1
    )
);
