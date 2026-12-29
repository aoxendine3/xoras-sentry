// Reference harness (dev tool, not in the npm package): runs gitleaks' real detector,
// default config, max-decode-depth 5, over base64-encoded fragments read as JSONL
// on stdin, and prints value-free findings (secrets and matches as SHA-256 only).
package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"

	"github.com/zricethezav/gitleaks/v8/detect"
	"github.com/zricethezav/gitleaks/v8/logging"
	"github.com/rs/zerolog"
)

type in struct {
	ID        string `json:"id"`
	B64       string `json:"b64"`
	Path      string `json:"path"`
	Commit    string `json:"commit"`
	StartLine int    `json:"startLine"`
}
type f struct {
	Rule      string   `json:"rule"`
	StartLine int      `json:"sl"`
	EndLine   int      `json:"el"`
	StartCol  int      `json:"sc"`
	EndCol    int      `json:"ec"`
	Secret    string   `json:"s"`
	Match     string   `json:"m"`
	Tags      []string `json:"t"`
}

func h(s string) string { x := sha256.Sum256([]byte(s)); return hex.EncodeToString(x[:8]) }

func main() {
	logging.Logger = logging.Logger.Level(zerolog.Disabled)
	d, err := detect.NewDetectorDefaultConfig()
	if err != nil {
		panic(err)
	}
	d.MaxDecodeDepth = 5
	r := bufio.NewReaderSize(os.Stdin, 1<<20)
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 1 {
			var x in
			if e := json.Unmarshal(line, &x); e != nil {
				panic(e)
			}
			raw, e := base64.StdEncoding.DecodeString(x.B64)
			if e != nil {
				panic(e)
			}
			frag := detect.Fragment{Raw: string(raw), FilePath: x.Path, CommitSHA: x.Commit, StartLine: x.StartLine}
			out := []f{}
			for _, g := range d.Detect(frag) {
				tags := []string{}
				for _, t := range g.Tags {
					tags = append(tags, t)
				}
				sort.Strings(tags)
				out = append(out, f{g.RuleID, g.StartLine, g.EndLine, g.StartColumn, g.EndColumn, h(g.Secret), h(g.Match), tags})
			}
			sort.Slice(out, func(i, j int) bool { return fmt.Sprint(out[i]) < fmt.Sprint(out[j]) })
			b, _ := json.Marshal(map[string]interface{}{"id": x.ID, "f": out})
			w.Write(append(b, '\n'))
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			panic(err)
		}
	}
}
