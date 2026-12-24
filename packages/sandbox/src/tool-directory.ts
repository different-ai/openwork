import { shellQuote } from "./shell.js";

export function directoryCommand(path: string, offset: number, limit: number): string {
  if (!path.startsWith("/") || path.includes("\0")) throw new Error("Expected an absolute directory path.");
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("Expected a positive directory offset and limit.");
  }
  return String.raw`target=${shellQuote(path)}
cd -P "$target" || exit 2
physical=$(pwd -P && printf .) || exit 2
[ "$physical" = "$target
." ] || exit 2
export LC_ALL=C
find . ! -name . -prune -print0 | sort -z | od -An -v -tu1 | awk -v start=${offset} -v limit=${limit} '
  BEGIN {
    row = 1
    escape[7] = "\\a"; escape[8] = "\\b"; escape[9] = "\\t"; escape[10] = "\\n"
    escape[11] = "\\v"; escape[12] = "\\f"; escape[13] = "\\r"; escape[92] = "\\\\"
  }
  {
    for (i = 1; i <= NF; i++) {
      byte = $i + 0
      if (byte == 0) {
        if (row >= start) {
          printf "\n"
          if (++count == limit) exit
        }
        row++
        prefix = 0
      } else if (prefix < 2) {
        prefix++
      } else if (row >= start) {
        if (byte in escape) printf "%s", escape[byte]
        else if (byte < 32 || byte == 127) printf "\\%03o", byte
        else printf "%c", byte
      }
    }
  }
' | head -c 32001`;
}
