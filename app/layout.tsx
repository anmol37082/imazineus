import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
 title: "Imazine Us",
 description: "Private file storage and sharing",
 icons: { icon: "/Logo.png" },
};
export default function RootLayout({children}:{children:React.ReactNode}) {
 return <html lang="en"><body>{children}</body></html>;
}
