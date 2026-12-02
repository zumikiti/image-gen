"use client";

import { useState } from "react";
import type { ContextTemplate, GeneratedImage } from "@/lib/types";
import {
  GenerationForm,
  type GenerationPrefill,
  type ReferenceSelection,
} from "./GenerationForm";

interface EditStagedGenerationProps {
  generation: GenerationPrefill;
  images: GeneratedImage[];
  contexts: ContextTemplate[];
}

/**
 * 仕込みを直す画面の器。
 *
 * 本文は生成フォームと共有する状態ゆえ、ここで持つ——`/` では
 * `GeneratorAndGallery` が同じ役をしておる(プロンプトの再利用のためじゃ)。
 */
export function EditStagedGeneration({
  generation,
  images,
  contexts,
}: EditStagedGenerationProps) {
  const [prompt, setPrompt] = useState(generation.prompt);
  const [reference, setReference] = useState<ReferenceSelection | null>(
    generation.referenceKind && generation.referenceId
      ? { kind: generation.referenceKind, id: generation.referenceId }
      : null,
  );

  return (
    <GenerationForm
      prompt={prompt}
      onPromptChange={setPrompt}
      contexts={contexts}
      images={images}
      reference={reference}
      onReferenceChange={setReference}
      editing={generation}
    />
  );
}
