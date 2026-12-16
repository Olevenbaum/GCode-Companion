## Machine / manufacturer profile submission

Use this template when adding dictionary codes for a machine, manufacturer or
firmware family. For fixing existing code definitions, use the
**Fix code definitions** template instead.

### Profile

- **Name:** <!-- human-readable, e.g. "Haas VF-2" -->
- **Level:** <!-- Machine / Manufacturer / Firmware family -->
- **Manufacturer / family:** <!-- required for machines, e.g. "haas" -->

### Files added / changed

<!-- e.g. dictionaries/machines/haas-vf2/machine.json + g-codes.json / m-codes.json -->

### Sources

<!-- links to the documentation these codes come from -->

### Checklist

- [ ] JSON files are valid (`npm run compile` not required, but files parse)
- [ ] Codes follow the `dictionaries/` folder structure from the README
- [ ] Descriptions are concise and accurate
