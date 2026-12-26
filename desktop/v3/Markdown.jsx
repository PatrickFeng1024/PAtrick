// Render only React text and formatting elements. No URL becomes an attribute.
export function tokens(parts, { code, link, paragraph }) {
  return parts?.map((t, i) => {
    const children = t.tokens ? tokens(t.tokens, { code, link }) : t.text;
    switch (t.type) {
      case "heading": {
        const H = "h" + Math.min(5, t.depth + 1);
        return <H key={i}>{children}</H>;
      }
      case "paragraph":
        return (
          <p key={i}>
            {children}
            {paragraph?.(t.text)}
          </p>
        );
      case "strong":
        return <strong key={i}>{children}</strong>;
      case "em":
        return <em key={i}>{children}</em>;
      case "del":
        return <del key={i}>{children}</del>;
      case "blockquote":
        return <blockquote key={i}>{children}</blockquote>;
      case "list": {
        const List = t.ordered ? "ol" : "ul";
        return (
          <List key={i} start={t.ordered ? t.start : undefined}>
            {t.items.map((a, j) => (
              <li key={j} data-task={a.task || undefined}>
                {tokens(a.tokens, { code, link })}
              </li>
            ))}
          </List>
        );
      }
      case "checkbox":
        return (
          <span key={i} className="md-check">
            {t.checked ? "☑ " : "☐ "}
          </span>
        );
      case "table": {
        const row = (cells, Tag) =>
          cells.map((cell, j) => (
            <Tag
              key={j}
              scope={Tag === "th" ? "col" : undefined}
              data-align={cell.align}
            >
              {tokens(cell.tokens, { code, link })}
            </Tag>
          ));
        return (
          <div key={i} className="md-table">
            <table>
              <thead>
                <tr>{row(t.header, "th")}</tr>
              </thead>
              <tbody>
                {t.rows.map((r, j) => (
                  <tr key={j}>{row(r, "td")}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "code":
        if (code) return code(t, i);
        return (
          <pre key={i}>
            <code>{t.text}</code>
          </pre>
        );
      case "codespan":
        return <code key={i}>{t.text}</code>;
      case "br":
        return <br key={i} />;
      case "hr":
        return <hr key={i} />;
      case "space":
        return null;
      case "link":
      case "image":
        return link(t, i);
      case "text":
        return t.tokens ? <span key={i}>{children}</span> : t.text;
      default:
        return <span key={i}>{t.raw}</span>;
    }
  });
}
