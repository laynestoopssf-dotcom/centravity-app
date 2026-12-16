"use client";

import { useEffect, useState } from "react";
import { supabase } from "../../utils/supabase";
import { publicAvailability, type Beta2Availability } from "../../utils/billingPlans";

/** Live founding-seat availability (public RPC, aggregates only). null while loading or if unavailable. */
export function useBeta2Availability(refreshKey: unknown = 0): Beta2Availability | null {
  const [availability, setAvailability] = useState<Beta2Availability | null>(null);
  useEffect(() => {
    let active = true;
    supabase.rpc("get_beta2_availability").then(({ data, error }) => {
      if (!active) return;
      if (error) console.warn("[billing] get_beta2_availability failed", error.message);
      setAvailability(error ? null : publicAvailability(data));
    });
    return () => {
      active = false;
    };
  }, [refreshKey]);
  return availability;
}
