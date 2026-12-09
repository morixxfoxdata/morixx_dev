import { glob } from "astro/loaders";
import { defineCollection } from "astro:content";
import { blogSchema } from "./schema";

const blog = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/blog" }),
  schema: blogSchema,
});

export const collections = { blog };
