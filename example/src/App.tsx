import { useMutation, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";

export default function App() {
  const orders = useQuery(api.orders.list);
  const place = useMutation(api.orders.place);
  return (
    <main>
      <h1>Orders</h1>
      <button onClick={() => void place({ number: String(Date.now()) })}>
        Place an order
      </button>
      <ul>
        {orders?.map(({ id, number, status, fix }) => (
          <li key={id}>
            Order {number}: <strong>{status ?? "removed"}</strong>
            {fix && <p>{fix}</p>}
          </li>
        ))}
      </ul>
    </main>
  );
}
