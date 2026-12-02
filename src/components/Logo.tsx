/** The SpeciMap pin and name, in the logo's navy and teal. */
export default function Logo({ large = false }: { large?: boolean }) {
  return (
    <span className={`flex items-center ${large ? 'flex-col gap-3' : 'gap-2'}`}>
      <img src="/logo-pin.png" alt="" className={large ? 'h-36' : 'h-12'} />
      <span className={`font-extrabold tracking-tight text-[#02284a] ${large ? 'text-4xl' : 'text-2xl'}`}>
        Speci<span className="text-[#078199]">Map</span>
      </span>
    </span>
  )
}
