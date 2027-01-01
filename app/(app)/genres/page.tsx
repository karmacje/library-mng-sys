import { GenreEditor } from "@/components/genres/genre-editor";

export default function GenresPage() {
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Genres</h1>
      <GenreEditor />
    </div>
  );
}
