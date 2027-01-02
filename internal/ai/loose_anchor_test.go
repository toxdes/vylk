package ai

import (
	"slices"
	"strings"
	"testing"
)

// The note after every suggestion is accepted.
func accepted(source string, hunks []Hunk) string {
	slices.SortFunc(hunks, func(a, b Hunk) int { return b.Start - a.Start })
	for _, h := range hunks {
		source = source[:h.Start] + h.After + source[h.End:]
	}
	return source
}

func TestQuoteMayRunAcrossBlocks(t *testing.T) {
	t.Parallel()
	days := "## 30\n\n- 0900-1030: Standup\n- 1030-1200: Reviews\n\n## 31\n- 0900-1000: Standup\n"
	type change struct{ in, before, after string }
	for name, tc := range map[string]struct {
		source, want string
		changes      []change
	}{
		"a blank line left out": {days, strings.Replace(days, "Reviews", "Reviews (90)", 1), []change{
			{"## 30", "## 30\n- 0900-1030: Standup\n- 1030-1200: Reviews", "## 30\n- 0900-1030: Standup\n- 1030-1200: Reviews (90)"}}},
		"a blank line added": {days, strings.Replace(days, "Standup\n", "Standup (60)\n", 2), []change{
			{"## 31", "## 31\n\n- 0900-1000: Standup\n", "## 31\n\n- 0900-1000: Standup (60)\n"},
			{"- 0900-1030", "Standup\n\n- 1030", "Standup (60)\n\n- 1030"}}},
		"quoted as it is, named by its second block": {days, strings.Replace(days, "## 31\n- 0900-1000: Standup", "## 31\n- 0900-1000: Standup (60)", 1), []change{
			{"- 0900-1000", "## 31\n- 0900-1000: Standup", "## 31\n- 0900-1000: Standup (60)"}}},
		"with a change of its own in each block": {"# One\n\ntwo words\n\nthree words\n", "# 1\n\n2 words\n\n3 words\n", []change{
			{"# One", "One\ntwo", "1\n2"}, {"three", "three", "3"}}},
		"Windows line endings": {"# One\r\n\r\n- two\r\n- three\r\n", "# One\r\n\r\n- two\r\n- more\r\n- three\r\n", []change{
			{"# One", "# One\n- two\n", "# One\n- two\n- more\n"}}},
		"text taken out":          {"# One\n\ntwo\n\nthree\n", "three\n", []change{{"# One", "# One\ntwo\nthree", "three"}}},
		"another quoted line":     {days, "", []change{{"## 30", "## 30\n- 0900-1030: Meeting", "## 30\n"}}},
		"lines in another order":  {days, "", []change{{"## 30", "- 1030-1200: Reviews\n- 0900-1030: Standup", "x"}}},
		"a line skipped":          {days, "", []change{{"## 30", "## 30\n- 1030-1200: Reviews", "x"}}},
		"two places":              {"# A\n\n- x\n\ntext\n\n# A\n- x\n", "", []change{{"# A", "# A\n\n\n- x", "y"}}},
		"none of the named block": {days, "", []change{{"## 31", "## 30\n- 0900-1030: Standup", "x"}}},
		"overlapping changes": {days, "", []change{
			{"## 30", "## 30\n- 0900-1030: Standup", "x"}, {"- 0900-1030", "Standup", "y"}}},
	} {
		t.Run(name, func(t *testing.T) {
			blocks, err := editableBlocks(tc.source, 0, 0)
			if err != nil {
				t.Fatal(err)
			}
			changes := make([]BlockChange, len(tc.changes))
			for i, c := range tc.changes {
				named := slices.IndexFunc(blocks, func(b Block) bool { return strings.HasPrefix(b.Text, c.in) })
				changes[i] = BlockChange{ID: blocks[named].ID, Before: c.before, After: c.after}
			}
			hunks, err := blockHunks(tc.source, "note", blocks, changes)
			if tc.want == "" {
				if err == nil {
					t.Fatalf("accepted as %q", accepted(tc.source, hunks))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, h := range hunks {
				if tc.source[h.Start:h.End] != h.Before {
					t.Fatalf("suggestion does not match its text: %+v", h)
				}
			}
			if got := accepted(tc.source, hunks); got != tc.want {
				t.Errorf("got  %q\nwant %q", got, tc.want)
			}
		})
	}
}

// A quote with other spacing finds the same place as the exact one, and changes only that.
func FuzzLooseQuote(f *testing.F) {
	f.Add("## 30\n\n- a\n- b\n\n## 31\n- c\n", uint16(0), uint16(12))
	f.Add("one\r\n\r\ntwo\r\n \t\r\nthree 🙂\r\n", uint16(1), uint16(20))
	f.Fuzz(func(t *testing.T, source string, from, to uint16) {
		if len(source) > 2048 || !ValidText(source, MaxSnapshot) || from >= to || int(to) > len(source) || runeFloor(source, int(from)) != int(from) || runeFloor(source, int(to)) != int(to) {
			t.Skip()
		}
		exact := source[from:to]
		quote := splitLines(exact)
		if len(quote.lines) < 2 {
			t.Skip()
		}
		blocks, err := editableBlocks(source, 0, 0)
		if err != nil {
			t.Skip()
		}
		named := slices.IndexFunc(blocks, func(b Block) bool { return b.End > int(from)+quote.starts[0] })
		loose := strings.Join(quote.lines, "\n\n\n")
		hunks, err := blockHunks(source, "note", blocks, []BlockChange{{ID: blocks[named].ID, Before: loose, After: "X"}})
		if err != nil {
			return // Repeated text.
		}
		body := trimBody(exact)
		if got := accepted(source, hunks); strings.Count(source, body) == 1 && got != strings.Replace(source, body, "X", 1) {
			t.Fatalf("got %q from %q", got, body)
		}
	})
}
