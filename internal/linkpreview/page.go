package linkpreview

import (
	"html"
	"strings"
	"unicode"
	"unicode/utf8"
)

const maxTitleRunes = 200

type page struct{ title, picture string }

// decode returns the page as UTF-8. Of the older encodings it knows Latin 1, the common one.
func decode(body []byte, charset string) string {
	text := string(body)
	if utf8.ValidString(text) {
		return text
	}
	if charset == "" {
		charset = declaredCharset(text)
	}
	switch strings.ToLower(charset) {
	case "iso-8859-1", "latin1", "windows-1252":
		runes := make([]rune, len(body))
		for i, b := range body {
			runes[i] = rune(b)
		}
		return string(runes)
	}
	return strings.ToValidUTF8(text, "\uFFFD")
}

func declaredCharset(text string) string {
	head := lowerASCII(text[:min(len(text), 1024)])
	_, after, found := strings.Cut(head, "charset=")
	if !found {
		return ""
	}
	after = strings.TrimLeft(after, `"' `)
	if end := strings.IndexAny(after, `"'; />`); end >= 0 {
		after = after[:end]
	}
	return after
}

// readPage finds what the page names itself: its social title and picture, or its title.
func readPage(source string) page {
	lower := lowerASCII(source)
	found := map[string]string{}
	for at := 0; at < len(source); {
		open := strings.IndexByte(source[at:], '<')
		if open < 0 {
			break
		}
		at += open + 1
		if strings.HasPrefix(source[at:], "!--") {
			end := strings.Index(source[at:], "-->")
			if end < 0 {
				break
			}
			at += end + 3
			continue
		}
		start := at
		for at < len(lower) && (lower[at] >= 'a' && lower[at] <= 'z' || lower[at] >= '0' && lower[at] <= '9') {
			at++
		}
		name := lower[start:at]
		if name == "" {
			continue
		}
		attributes, next := readAttributes(source, at)
		at = next
		switch name {
		case "meta":
			key := lowerASCII(attributes["property"])
			if key == "" {
				key = lowerASCII(attributes["name"])
			}
			if value := strings.TrimSpace(attributes["content"]); value != "" && found[key] == "" {
				found[key] = value
			}
		case "script", "style", "template", "textarea", "title", "svg":
			end := strings.Index(lower[at:], "</"+name)
			if end < 0 {
				at = len(source)
				break
			}
			if name == "title" && found["title"] == "" {
				found["title"] = html.UnescapeString(source[at : at+end])
			}
			at += end
		}
	}
	return page{
		title: cleanTitle(first(found, "og:title", "twitter:title", "title")),
		picture: first(found, "og:image:secure_url", "og:image", "og:image:url", "twitter:image",
			"twitter:image:src"),
	}
}

func first(found map[string]string, keys ...string) string {
	for _, key := range keys {
		if found[key] != "" {
			return found[key]
		}
	}
	return ""
}

// readAttributes reads a tag from after its name, and returns the offset after the tag.
func readAttributes(source string, at int) (map[string]string, int) {
	attributes := map[string]string{}
	for at < len(source) {
		for at < len(source) && (isSpace(source[at]) || source[at] == '/') {
			at++
		}
		if at == len(source) || source[at] == '>' {
			return attributes, min(at+1, len(source))
		}
		start := at
		at++
		for at < len(source) && !isSpace(source[at]) && !strings.ContainsRune("=/>", rune(source[at])) {
			at++
		}
		name := lowerASCII(source[start:at])
		for at < len(source) && isSpace(source[at]) {
			at++
		}
		if at == len(source) || source[at] != '=' {
			continue
		}
		at++
		for at < len(source) && isSpace(source[at]) {
			at++
		}
		var value string
		if at < len(source) && (source[at] == '"' || source[at] == '\'') {
			end := strings.IndexByte(source[at+1:], source[at])
			if end < 0 {
				return attributes, len(source)
			}
			value = source[at+1 : at+1+end]
			at += end + 2
		} else {
			start := at
			for at < len(source) && !isSpace(source[at]) && source[at] != '>' {
				at++
			}
			value = source[start:at]
		}
		if _, repeated := attributes[name]; !repeated {
			attributes[name] = html.UnescapeString(value)
		}
	}
	return attributes, len(source)
}

func isSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\f'
}

// lowerASCII keeps every offset, which strings.ToLower does not.
func lowerASCII(text string) string {
	lower := []byte(text)
	for i, b := range lower {
		if b >= 'A' && b <= 'Z' {
			lower[i] = b + 'a' - 'A'
		}
	}
	return string(lower)
}

// One line without control or text-direction characters. Text that could not be decoded is no
// title.
func cleanTitle(title string) string {
	if strings.ContainsRune(title, utf8.RuneError) {
		return ""
	}
	title = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return ' '
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, title)
	title = strings.Join(strings.Fields(title), " ")
	if runes := []rune(title); len(runes) > maxTitleRunes {
		title = strings.TrimSpace(string(runes[:maxTitleRunes])) + "…"
	}
	return title
}
