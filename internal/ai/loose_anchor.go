package ai

import (
	"sort"
	"strings"
)

// Small models quote a heading together with the list below it, which are two blocks,
// and add or drop the blank line between them. Such a quote still names one place when
// its lines are in the shared text word for word, in order, and only once.

// textLines is a text without its blank lines. Line i is in the source at starts[i], and
// in joined, where one line break separates the lines, at offsets[i].
type textLines struct {
	lines           []string
	starts, offsets []int
	joined          string
}

func splitLines(text string) textLines {
	var t textLines
	var joined strings.Builder
	offset := 0
	for raw := range strings.SplitAfterSeq(text, "\n") {
		line := strings.TrimRight(raw, "\r\n")
		if strings.Trim(line, " \t\r") != "" {
			if len(t.lines) > 0 {
				joined.WriteByte('\n')
			}
			t.lines = append(t.lines, line)
			t.starts = append(t.starts, offset)
			t.offsets = append(t.offsets, joined.Len())
			joined.WriteString(line)
		}
		offset += len(raw)
	}
	t.joined = joined.String()
	return t
}

func (t textLines) source(offset int) int {
	line := sort.SearchInts(t.offsets, offset+1) - 1
	return t.starts[line] + offset - t.offsets[line]
}

// gap is the source text between line i and the next one.
func (t textLines) gap(source string, i int) string {
	return source[t.starts[i]+len(t.lines[i]) : t.starts[i+1]]
}

// locateLoosely finds the quote of a change that its block does not hold as written. The
// place has to include some of that block.
func locateLoosely(source string, shared textLines, block Block, change BlockChange) (span, error) {
	missing := &anchorError{change: change, missing: true, reason: "before must match exact text in the identified block; copy Markdown, whitespace and punctuation exactly"}
	quote := trimBody(change.Before)
	quoted := splitLines(quote)
	// On one line, there is no spacing between lines to differ.
	if len(quoted.lines) < 2 {
		return span{}, missing
	}
	at := strings.Index(shared.joined, quoted.joined)
	if at < 0 {
		return span{}, missing
	}
	if strings.Contains(shared.joined[at+1:], quoted.joined) {
		return span{}, ambiguousAnchor(change)
	}
	start, end := shared.source(at), shared.source(at+len(quoted.joined)-1)+1
	if start >= block.End || end <= block.Start {
		return span{}, missing
	}
	return span{start, end, keepSpacing(source[start:end], quote, quoted, trimBody(change.After))}, nil
}

func trimBody(text string) string {
	start, end := blockBodyBounds(text)
	return text[start:end]
}

// keepSpacing puts the note's own spacing back in after where the quote got it wrong.
func keepSpacing(original, quote string, quoted textLines, after string) string {
	if strings.Contains(original, "\r\n") && !strings.Contains(quote, "\r\n") && !strings.Contains(after, "\r\n") {
		quote, after = strings.ReplaceAll(quote, "\n", "\r\n"), strings.ReplaceAll(after, "\n", "\r\n")
		quoted = splitLines(quote)
	}
	present, next := splitLines(original), splitLines(after)
	index := make(map[string]int, len(next.lines))
	for i, line := range next.lines {
		if _, repeated := index[line]; repeated {
			i = -1
		}
		index[line] = i
	}
	gaps := make(map[int]string)
	for i := range len(quoted.lines) - 1 {
		wrong, right := quoted.gap(quote, i), present.gap(original, i)
		if wrong == right {
			continue
		}
		at := i
		// With as many lines as before, the lines pair up even where all of them changed.
		if len(next.lines) != len(quoted.lines) {
			above, kept := index[quoted.lines[i]]
			if !kept || above < 0 {
				if above, kept = index[quoted.lines[i+1]]; !kept {
					continue
				}
				above--
			}
			at = above
		}
		if at >= 0 && at+1 < len(next.lines) && next.gap(after, at) == wrong {
			gaps[at] = right
		}
	}
	if len(gaps) == 0 {
		return after
	}
	var result strings.Builder
	for i, line := range next.lines {
		result.WriteString(line)
		if i+1 < len(next.lines) {
			gap, changed := gaps[i]
			if !changed {
				gap = next.gap(after, i)
			}
			result.WriteString(gap)
		}
	}
	return result.String()
}
