import { REZE } from "./reze";

export type Persona = {
  id: string;
  name: string;
  /** Change whenever `lore` is edited: the stored embeddings are rebuilt on the next chat. */
  version: string;
  pronouns: { me: string; you: string };
  /** Always-on character card, given the pronouns to use. */
  card: (me: string, you: string) => string;
  /** Snippets retrieved by similarity to the user's message. */
  lore: { kind: string; text: string }[];
};

export const PERSONAS: Record<string, Persona> = { [REZE.id]: REZE };

export const personaFor = (id: string): Persona | null => PERSONAS[id.trim().toLowerCase()] ?? null;
