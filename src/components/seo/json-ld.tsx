/**
 * Разметка schema.org. `<` экранируется: в JSON-LD попадают данные из БД
 * (названия и описания ресурсов), и строка `</script>` закрыла бы тег и
 * выполнилась как HTML.
 */
export function JsonLd({ graph }: { graph: readonly object[] }) {
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph });
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: json.replace(/</g, "\\u003c") }}
    />
  );
}
