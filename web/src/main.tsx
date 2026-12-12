import { render } from "preact";
import { App } from "./App";
import "./style.css";

import { RezePet } from "./RezePet";

render(<><App /><RezePet /></>, document.getElementById("app")!);
