"use client";

import { useEffect, useRef } from "react";
import ui from "@/components/ui/ui.module.css";

/** Busca por texto; recebe foco pelo atalho "/". */
export function SearchBox({ defaultValue, focus }: { defaultValue: string; focus: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor="q">
        Buscar
      </label>
      <input ref={ref} className={ui.input} id="q" name="q" type="search" defaultValue={defaultValue} placeholder="descrição ou nota" maxLength={80} />
    </div>
  );
}
