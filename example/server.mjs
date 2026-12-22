import { createServer } from "node:http";

const tasks = [];
const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Tasks</title>
<style>body{font:18px system-ui;max-width:32rem;margin:4rem auto}input,button{font:inherit;padding:.4rem .8rem}</style>
<h1>Tasks</h1>
<form><label>New task <input name="task" required></label> <button>Add</button></form>
<ul></ul>
<script>
const list = document.querySelector("ul");
const show = (tasks) => list.replaceChildren(...tasks.map((task) => {
  const item = document.createElement("li");
  item.textContent = task;
  return item;
}));
const load = async (init) => show(await (await fetch("/tasks", init)).json());
document.querySelector("form").onsubmit = async (event) => {
  event.preventDefault();
  const input = event.target.task;
  await load({ method: "POST", body: input.value });
  input.value = "";
};
load();
</script>
</html>`;

createServer(async (request, response) => {
  if (request.url === "/tasks") {
    if (request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      tasks.push(body);
    }
    response.setHeader("content-type", "application/json");
    return response.end(JSON.stringify(tasks));
  }
  response.setHeader("content-type", "text/html");
  response.end(page);
}).listen(4173, "127.0.0.1");
